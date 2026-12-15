'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { stageNameProblem, subStageNameProblem } from '@/lib/pipeline/names';

/**
 * Pipeline configuration.
 *
 * The screen described required-input gates, a transition blacklist, an SLA and
 * contact suppression as things the system does — and offered no way to change any
 * of them. Everything the page displays is editable here, because a pipeline that
 * only a database client can alter is a pipeline that never gets corrected.
 */

const LOSS_CATEGORIES = ['contactability', 'qualification', 'genuine_loss', 'competitive'];

function bad(msg: string): never {
  redirect('/admin/stages?error=' + encodeURIComponent(msg));
}

async function audit(
  organizationId: string, actorId: string, action: string, entityId: string | null,
  changes: unknown[], reason?: string,
) {
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Pipeline',$2,$3,$4,$5::jsonb,$6)`,
    [organizationId, action, entityId, actorId, JSON.stringify(changes), reason ?? null],
  );
}

export async function addStage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const name = String(formData.get('name') ?? '').trim();
  const color = String(formData.get('color') ?? '#3b82f6');
  if (!name) bad('A stage needs a name.');
  { const problem = await stageNameProblem(p.organizationId, name, null); if (problem) bad(problem); }
  if (!/^#[0-9a-f]{6}$/i.test(color)) bad('Colour must be a hex value such as #3b82f6.');

  const journey = (await pool.query(
    `SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [p.organizationId])).rows[0];
  if (!journey) bad('This organization has no lead journey to add a stage to.');

  const row = (await pool.query(
    `INSERT INTO stages (organization_id, journey_id, name, color, sort_order)
     VALUES ($1,$2,$3,$4,
       (SELECT coalesce(max(sort_order),0) + 10 FROM stages WHERE organization_id=$1))
     RETURNING id`,
    [p.organizationId, journey.id, name, color])).rows[0];

  await audit(p.organizationId, p.membershipId, 'Created', row.id, [{ field: 'name', from: null, to: name }]);
  revalidatePath('/admin/stages');
}

export async function updateStage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown stage.');

  const before = (await pool.query(
    `SELECT * FROM stages WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!before) bad('That stage is not in this organization.');

  const name = String(formData.get('name') ?? '').trim() || before.name;
  if (name !== before.name) { const problem = await stageNameProblem(p.organizationId, name, id); if (problem) bad(problem); }
  const color = String(formData.get('color') ?? before.color);
  if (!/^#[0-9a-f]{6}$/i.test(color)) bad('Colour must be a hex value such as #3b82f6.');

  const slaRaw = String(formData.get('slaHours') ?? '').trim();
  let slaHours: number | null = null;
  if (slaRaw) {
    const n = Number(slaRaw);
    if (!Number.isInteger(n) || n <= 0) bad('SLA must be a whole number of hours, or blank for none.');
    slaHours = n;
  }

  const flag = (k: string) => formData.get(k) === 'on';
  const sortRaw = Number(formData.get('sortOrder') ?? before.sort_order);
  const sortOrder = Number.isFinite(sortRaw) ? Math.trunc(sortRaw) : before.sort_order;

  // The blacklist may only name stages in this organization, or it becomes a way to
  // smuggle foreign ids into a lead's transition checks.
  const blacklist = formData.getAll('cannotMoveTo').map(String).filter(isUuid);
  if (blacklist.length) {
    const owned = await pool.query(
      `SELECT count(*)::int AS n FROM stages WHERE id = ANY($1::uuid[]) AND organization_id=$2`,
      [blacklist, p.organizationId]);
    if (Number(owned.rows[0].n) !== blacklist.length) bad('That transition blacklist references an unknown stage.');
  }
  if (blacklist.includes(id)) bad('A stage cannot blacklist itself.');

  await pool.query(
    `UPDATE stages SET name=$3, color=$4, sort_order=$5, sla_hours=$6,
            note_required=$7, follow_up_required=$8, follow_up_message_required=$9,
            suppresses_contact=$10, is_done=$11, is_enrollment=$12, active=$13,
            cannot_move_to=$14::jsonb
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, name, color, sortOrder, slaHours,
      flag('noteRequired'), flag('followUpRequired'), flag('followUpMessageRequired'),
      flag('suppressesContact'), flag('isDone'), flag('isEnrollment'), flag('active'),
      JSON.stringify(blacklist)],
  );

  const changed: unknown[] = [];
  const cmp: [string, unknown, unknown][] = [
    ['name', before.name, name], ['color', before.color, color],
    ['sort_order', before.sort_order, sortOrder], ['sla_hours', before.sla_hours, slaHours],
    ['note_required', before.note_required, flag('noteRequired')],
    ['follow_up_required', before.follow_up_required, flag('followUpRequired')],
    ['follow_up_message_required', before.follow_up_message_required, flag('followUpMessageRequired')],
    ['suppresses_contact', before.suppresses_contact, flag('suppressesContact')],
    ['is_done', before.is_done, flag('isDone')],
    ['is_enrollment', before.is_enrollment, flag('isEnrollment')],
    ['active', before.active, flag('active')],
    ['cannot_move_to', (before.cannot_move_to ?? []).join(','), blacklist.join(',')],
  ];
  for (const [field, from, to] of cmp) if (String(from) !== String(to)) changed.push({ field, from, to });
  if (changed.length) await audit(p.organizationId, p.membershipId, 'Updated', id, changed);

  revalidatePath('/admin/stages');
  revalidatePath('/leads');
}

export async function setDefaultStage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown stage.');
  const owned = await pool.query(
    `SELECT 1 FROM stages WHERE id=$1 AND organization_id=$2`, [id, p.organizationId]);
  if (!owned.rowCount) bad('That stage is not in this organization.');

  // Exactly one default, enforced by doing both halves in one transaction.
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`UPDATE stages SET is_default=false WHERE organization_id=$1`, [p.organizationId]);
    await c.query(`UPDATE stages SET is_default=true WHERE id=$1 AND organization_id=$2`, [id, p.organizationId]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }

  await audit(p.organizationId, p.membershipId, 'Updated', id, [{ field: 'is_default', from: false, to: true }]);
  revalidatePath('/admin/stages');
}

export async function addSubStage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const stageId = String(formData.get('stageId') ?? '');
  const name = String(formData.get('name') ?? '').trim();
  const lossCategory = String(formData.get('lossCategory') ?? '') || null;
  if (!isUuid(stageId)) bad('Unknown stage.');
  if (!name) bad('A sub-stage needs a name.');
  if (lossCategory && !LOSS_CATEGORIES.includes(lossCategory)) bad('Unknown loss category.');

  const owned = await pool.query(
    `SELECT 1 FROM stages WHERE id=$1 AND organization_id=$2`, [stageId, p.organizationId]);
  if (!owned.rowCount) bad('That stage is not in this organization.');
  { const problem = await subStageNameProblem(stageId, name, null); if (problem) bad(problem); }

  const row = (await pool.query(
    `INSERT INTO sub_stages (organization_id, stage_id, name, loss_category, suppresses_contact, sort_order)
     VALUES ($1,$2,$3,$4,$5,
       (SELECT coalesce(max(sort_order),0) + 10 FROM sub_stages WHERE stage_id=$2))
     RETURNING id`,
    [p.organizationId, stageId, name, lossCategory, formData.get('suppressesContact') === 'on'])).rows[0];

  await audit(p.organizationId, p.membershipId, 'Created', row.id,
    [{ field: 'name', from: null, to: name }, { field: 'loss_category', from: null, to: lossCategory }]);
  revalidatePath('/admin/stages');
}

export async function updateSubStage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown sub-stage.');
  const before = (await pool.query(
    `SELECT * FROM sub_stages WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!before) bad('That sub-stage is not in this organization.');

  const name = String(formData.get('name') ?? '').trim() || before.name;
  if (name !== before.name) { const problem = await subStageNameProblem(before.stage_id, name, id); if (problem) bad(problem); }
  const lossCategory = String(formData.get('lossCategory') ?? '') || null;
  if (lossCategory && !LOSS_CATEGORIES.includes(lossCategory)) bad('Unknown loss category.');
  const suppresses = formData.get('suppressesContact') === 'on';
  const active = formData.get('active') === 'on';

  await pool.query(
    `UPDATE sub_stages SET name=$3, loss_category=$4, suppresses_contact=$5, active=$6
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, name, lossCategory, suppresses, active]);

  const changed: unknown[] = [];
  for (const [field, from, to] of [
    ['name', before.name, name], ['loss_category', before.loss_category, lossCategory],
    ['suppresses_contact', before.suppresses_contact, suppresses], ['active', before.active, active],
  ] as [string, unknown, unknown][]) if (String(from) !== String(to)) changed.push({ field, from, to });
  if (changed.length) await audit(p.organizationId, p.membershipId, 'Updated', id, changed);

  revalidatePath('/admin/stages');
}
