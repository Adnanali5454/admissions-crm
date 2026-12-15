'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, leadInScope, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * Triage: promoting a raw lead into the worked pipeline, or discarding it.
 *
 * The screen said "dedupe and verify here, then promote to the worked pipeline" and
 * offered neither control, so the raw journey was a dead end — every lead arriving
 * through ingestion stayed there for ever.
 */

function bad(msg: string): never {
  redirect('/raw-leads?error=' + encodeURIComponent(msg));
}

export async function promoteRawLeads(formData: FormData) {
  const p = await requirePermission('lead.edit');
  const ids = formData.getAll('leadIds').map(String).filter(isUuid);
  if (!ids.length) bad('Select at least one raw lead to promote.');

  const leadJourney = (await pool.query(
    `SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [p.organizationId])).rows[0];
  if (!leadJourney) bad('This organization has no lead journey to promote into.');
  const defaultStage = (await pool.query(
    `SELECT id FROM stages WHERE organization_id=$1 AND is_default = true AND active LIMIT 1`,
    [p.organizationId])).rows[0];

  // Only raw leads inside the caller's own scope may be promoted, and only ones that
  // really are raw — re-promoting a worked lead would reset its stage history.
  const permitted: string[] = [];
  for (const id of ids) {
    const inScope = await leadInScope(p, id);
    if (!inScope) continue;
    const raw = await pool.query(
      `SELECT 1 FROM leads l JOIN journeys j ON j.id=l.journey_id AND j.key='raw'
        WHERE l.id=$1 AND l.organization_id=$2`, [id, p.organizationId]);
    if (raw.rowCount) permitted.push(id);
  }
  if (!permitted.length) bad('None of those leads are raw leads you can work on.');

  // A promotion that dropped halfway would leave leads in the worked journey with no
  // stage and no history, so the moves and their activity rows commit together.
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `UPDATE leads SET journey_id=$2, stage_id=COALESCE(stage_id,$3), stage_entered_at=now(), updated_at=now()
        WHERE id = ANY($1::uuid[]) AND organization_id=$4`,
      [permitted, leadJourney.id, defaultStage?.id ?? null, p.organizationId]);
    await c.query(
      `INSERT INTO bulk_actions (organization_id, type, actor_id, target_count, success_count,
                                 error_count, status, undo_data)
       VALUES ($1,'raw_lead_promotion',$2,$3,$4,$5,'completed','[]'::jsonb)`,
      [p.organizationId, p.membershipId, ids.length, permitted.length, ids.length - permitted.length]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }

  // Activity and automation run outside the transaction: each has its own transaction
  // and a failure here must not undo a promotion that already succeeded.
  const { recordActivity } = await import('@/lib/activity/record');
  const { dispatch } = await import('@/lib/automation/ports');
  for (const id of permitted) {
    await recordActivity({
      organizationId: p.organizationId, leadId: id, type: 'stage_changed',
      actorId: p.membershipId, body: 'Promoted from raw leads',
      toStageId: defaultStage?.id ?? null,
    });
    await dispatch({ trigger: 'lead_created', organizationId: p.organizationId, leadId: id });
  }

  revalidatePath('/raw-leads');
  revalidatePath('/leads');
  redirect(`/leads?promoted=${permitted.length}`);
}

export async function discardRawLeads(formData: FormData) {
  const p = await requirePermission('lead.edit');
  const ids = formData.getAll('leadIds').map(String).filter(isUuid);
  const reason = String(formData.get('reason') ?? '').trim();
  if (!ids.length) bad('Select at least one raw lead to discard.');
  if (!reason) bad('Discarding a lead needs a reason — it is the only record of why.');

  const permitted: string[] = [];
  for (const id of ids) if (await leadInScope(p, id)) permitted.push(id);
  if (!permitted.length) bad('None of those leads are available to you.');

  // Soft delete. A discarded lead that re-enquires must still be recognisable as the
  // same person, which a hard delete would destroy along with its attribution history.
  await pool.query(
    `UPDATE leads SET deleted_at=now(), updated_at=now()
      WHERE id = ANY($1::uuid[]) AND organization_id=$2`, [permitted, p.organizationId]);
  for (const id of permitted) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Lead','Deleted',$2,$3,'[]'::jsonb,$4)`,
      [p.organizationId, id, p.membershipId, reason]);
  }

  revalidatePath('/raw-leads');
}
