'use server';

import { calendarDay } from '@/lib/calendar-day';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { phoneKey } from '@/lib/phone';

const BASE = '/admin/privacy';
const bad = (m: string): never => redirect(`${BASE}?error=${encodeURIComponent(m)}`);
const ok = (m: string): never => redirect(`${BASE}?ok=${encodeURIComponent(m)}`);

async function patchSettings(orgId: string, patch: Record<string, unknown>) {
  await pool.query(`UPDATE organizations SET settings = coalesce(settings,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`, [orgId, JSON.stringify(patch)]);
}

export async function saveSettings(formData: FormData) {
  const p = await requirePermission('config.manage');
  const n = (k: string, d: number) => Math.max(0, Math.trunc(Number(formData.get(k) ?? d) || d));
  await patchSettings(p.organizationId, {
    require_call_outcome: formData.get('require_call_outcome') === 'on',
    capture_unknown_whatsapp: formData.get('capture_unknown_whatsapp') === 'on',
    export_row_cap: n('export_row_cap', 1000),
    export_row_cap_per_day: n('export_row_cap_per_day', 5000),
    first_touch_sla_minutes: n('first_touch_sla_minutes', 60),
    retention_months_unconverted: n('retention_months_unconverted', 0),
    working_hours: {
      start: String(formData.get('wh_start') ?? '09:30'), end: String(formData.get('wh_end') ?? '20:00'),
      days: formData.getAll('wh_days').map(Number).filter((d) => d >= 0 && d <= 6),
    },
  });
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason) VALUES ($1,'Config','Updated',$2,'[]'::jsonb,'privacy and control settings')`, [p.organizationId, p.membershipId]);
  revalidatePath(BASE); ok('Settings saved.');
}

export async function importDnd(formData: FormData) {
  const p = await requirePermission('config.manage');
  const raw = String(formData.get('numbers') ?? '');
  const keys = [...new Set(raw.split(/[\s,;]+/).map((x) => phoneKey(x)).filter((k) => k.length === 10))];
  if (!keys.length) bad('Paste at least one ten-digit number.');
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    await pool.query(
      `INSERT INTO dnd_numbers (organization_id, phone_key) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [p.organizationId, chunk]);
  }
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason) VALUES ($1,'Compliance','Updated',$2,$3::jsonb,'DND register imported')`, [p.organizationId, p.membershipId, JSON.stringify([{ field: 'dnd_numbers', to: keys.length }])]);
  revalidatePath(BASE); ok(`${keys.length} numbers added to the do-not-disturb register.`);
}

export async function addClaim(formData: FormData) {
  const p = await requirePermission('claims.manage');
  const phrase = String(formData.get('phrase') ?? '').trim();
  if (!phrase) bad('Type the phrase to forbid.');
  await pool.query(`INSERT INTO banned_claims (organization_id, phrase, reason) VALUES ($1,$2,$3) ON CONFLICT (organization_id, phrase) DO UPDATE SET active=true`,
    [p.organizationId, phrase, String(formData.get('reason') ?? '').trim() || null]);
  revalidatePath(BASE); ok('Added.');
}
export async function toggleClaim(formData: FormData) {
  const p = await requirePermission('claims.manage');
  await pool.query(`UPDATE banned_claims SET active = NOT active WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  revalidatePath(BASE); ok('Updated.');
}

export async function addHoliday(formData: FormData) {
  const p = await requirePermission('config.manage');
  const day = String(formData.get('day') ?? '');
  if (!calendarDay(day)) bad('Pick a real date.');
  await pool.query(`INSERT INTO holidays (organization_id, day, name) VALUES ($1,$2,$3) ON CONFLICT (organization_id, day) DO UPDATE SET name=EXCLUDED.name`,
    [p.organizationId, day, String(formData.get('name') ?? '').trim() || 'Holiday']);
  revalidatePath(BASE); ok('Holiday added; SLA clocks skip it.');
}
export async function removeHoliday(formData: FormData) {
  const p = await requirePermission('config.manage');
  await pool.query(`DELETE FROM holidays WHERE organization_id=$1 AND day=$2`, [p.organizationId, String(formData.get('day'))]);
  revalidatePath(BASE); ok('Removed.');
}

/** An erasure request, found by lead reference. It is verified by a person, warned 48 hours ahead, then carried out. */
export async function requestErasure(formData: FormData) {
  const p = await requirePermission('erasure.manage');
  const ref = String(formData.get('reference') ?? '').trim();
  const lead = (await pool.query(`SELECT id FROM leads WHERE organization_id=$1 AND reference=$2 AND deleted_at IS NULL`, [p.organizationId, ref])).rows[0];
  if (!lead) bad(`No lead has the reference "${ref}".`);
  await pool.query(`INSERT INTO erasure_requests (organization_id, lead_id, requested_by, reason) VALUES ($1,$2,$3,$4)`,
    [p.organizationId, lead.id, String(formData.get('requested_by') ?? '').trim() || null, String(formData.get('reason') ?? '').trim() || null]);
  revalidatePath(BASE); ok('Request logged. Verify the requester’s identity, then press Verify.');
}
export async function verifyErasure(formData: FormData) {
  const p = await requirePermission('erasure.manage');
  const id = String(formData.get('id'));
  if (!isUuid(id)) bad('Unknown request.');
  await pool.query(`UPDATE erasure_requests SET status='verified' WHERE id=$1 AND organization_id=$2 AND status='requested'`, [id, p.organizationId]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Privacy','Updated',$2,$3,'[]'::jsonb,'erasure request verified')`, [p.organizationId, id, p.membershipId]);
  revalidatePath(BASE); ok('Verified. The person is warned and the data is erased after 48 hours.');
}
export async function refuseErasure(formData: FormData) {
  const p = await requirePermission('erasure.manage');
  await pool.query(`UPDATE erasure_requests SET status='refused', reason=coalesce($3, reason) WHERE id=$1 AND organization_id=$2 AND status IN ('requested','verified','warned')`,
    [String(formData.get('id')), p.organizationId, String(formData.get('why') ?? '').trim() || null]);
  revalidatePath(BASE); ok('Request closed without erasure.');
}

/** A full-database export: asked for with a reason, approved by a different person, and then available for a day. */
export async function requestFullExport(formData: FormData) {
  const p = await requirePermission('export.full');
  const reason = String(formData.get('reason') ?? '').trim();
  if (reason.length < 10) bad('Say why a full export is needed (at least a sentence).');
  await pool.query(
    `INSERT INTO export_log (organization_id, membership_id, entity, filter, row_count, includes_pii, reason)
     VALUES ($1,$2,'FULL EXPORT REQUEST',$3::jsonb,0,true,$4)`, [p.organizationId, p.membershipId, JSON.stringify({ status: 'requested' }), reason]);
  const { notify } = await import('@/lib/notifications/notify');
  const approvers = (await pool.query(
    `SELECT m.id FROM user_org_memberships m JOIN role_permissions rp ON rp.role_id=m.role_id AND rp.permission_id='export.approve'
      WHERE m.organization_id=$1 AND m.state='active' AND m.id <> $2`, [p.organizationId, p.membershipId])).rows;
  for (const a of approvers) await notify({ organizationId: p.organizationId, membershipId: a.id, kind: 'approval', title: 'A full-database export needs approval', link: BASE });
  revalidatePath(BASE); ok('Requested. A different administrator has to approve it.');
}
export async function approveFullExport(formData: FormData) {
  const p = await requirePermission('export.approve');
  const id = String(formData.get('id'));
  const r = (await pool.query(`SELECT membership_id FROM export_log WHERE id=$1 AND organization_id=$2 AND entity='FULL EXPORT REQUEST'`, [id, p.organizationId])).rows[0];
  if (!r) bad('Unknown request.');
  if (r.membership_id === p.membershipId) bad('A different person has to approve it — two people, not one.');
  await pool.query(`UPDATE export_log SET approved_by_id=$3, filter = filter || '{"status":"approved"}'::jsonb WHERE id=$1 AND organization_id=$2`, [id, p.organizationId, p.membershipId]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Export','Approved',$2,$3,'[]'::jsonb,'full export approved')`, [p.organizationId, id, p.membershipId]);
  revalidatePath(BASE); ok('Approved. The requester can download it for the next 24 hours.');
}
