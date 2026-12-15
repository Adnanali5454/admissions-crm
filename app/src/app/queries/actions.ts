'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, requireChildAccess, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * Answering and closing a query.
 *
 * The screen counted queries that had never been answered and gave nobody a way to
 * answer one. first_response_at is stamped on the first reply and never moved after,
 * because the metric it feeds is time-to-first-response — overwriting it on a second
 * reply would quietly flatter every number on the page.
 */

function bad(msg: string): never {
  redirect('/queries?error=' + encodeURIComponent(msg));
}

export async function respondToQuery(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const { p, leadId } = await requireChildAccess('lead.edit', 'queries', id);
  const body = String(formData.get('body') ?? '').trim();
  const close = formData.get('close') === 'on';
  if (!body) bad('A response cannot be empty.');

  const row = (await pool.query(
    `UPDATE queries
        SET first_response_at = COALESCE(first_response_at, now()),
            status = CASE WHEN $3 THEN 'closed' ELSE 'ongoing' END,
            closed_at = CASE WHEN $3 THEN now() ELSE closed_at END
      WHERE id=$1 AND organization_id=$2
      RETURNING subject, status`,
    [id, p.organizationId, close])).rows[0];
  if (!row) bad('That query no longer exists.');

  // The reply belongs on the lead's timeline, not only in the query row, so the next
  // person to open the lead can see what was said without hunting for it.
  if (leadId) {
    const { recordActivity } = await import('@/lib/activity/record');
    await recordActivity({
      organizationId: p.organizationId, leadId, type: close ? 'query_closed' : 'query_responded',
      actorId: p.membershipId, body,
      payload: { queryId: id, subject: row.subject, closed: close },
    });
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Query',$2,$3,$4,'[]'::jsonb,$5)`,
    [p.organizationId, close ? 'Updated' : 'Updated', id, p.membershipId,
      close ? 'answered and closed' : 'answered']);

  revalidatePath('/queries');
  if (leadId) revalidatePath(`/leads/${leadId}`);
}

export async function reopenQuery(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const { p } = await requireChildAccess('lead.edit', 'queries', id);
  await pool.query(
    `UPDATE queries SET status='ongoing', closed_at=NULL WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Query','Updated',$2,$3,'[]'::jsonb,'reopened')`,
    [p.organizationId, id, p.membershipId]);
  revalidatePath('/queries');
}

export async function assignQuery(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const { p } = await requireChildAccess('lead.edit', 'queries', id);
  const to = String(formData.get('assigneeId') ?? '') || null;
  if (to && !isUuid(to)) bad('Unknown user.');
  if (to) {
    const ok = await pool.query(
      `SELECT 1 FROM user_org_memberships WHERE id=$1 AND organization_id=$2 AND state='active'`,
      [to, p.organizationId]);
    if (!ok.rowCount) bad('That user is not an active member of this organization.');
  }
  await pool.query(
    `UPDATE queries SET assignee_id=$3 WHERE id=$1 AND organization_id=$2`, [id, p.organizationId, to]);
  revalidatePath('/queries');
}

/** Raise a query against a lead, so the screen is reachable from inside the product. */
export async function createQuery(formData: FormData) {
  const p = await requirePermission('lead.edit');
  const leadId = String(formData.get('leadId') ?? '');
  const subject = String(formData.get('subject') ?? '').trim();
  const category = String(formData.get('category') ?? '').trim() || null;
  if (!subject) bad('A query needs a subject.');

  let owned: string | null = null;
  if (leadId) {
    const { leadInScope } = await import('@/lib/auth/guard');
    const lead = await leadInScope(p, leadId);
    if (!lead) bad('That lead is not available to you.');
    owned = lead.id;
  }

  await pool.query(
    `INSERT INTO queries (organization_id, lead_id, category, subject, status, assignee_id)
     VALUES ($1,$2,$3,$4,'open',$5)`,
    [p.organizationId, owned, category, subject, p.membershipId]);
  revalidatePath('/queries');
  if (owned) revalidatePath(`/leads/${owned}`);
}
