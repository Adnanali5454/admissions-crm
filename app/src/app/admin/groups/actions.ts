'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

const BASE = '/admin/groups';
const ok = (m: string): never => redirect(`${BASE}?ok=${encodeURIComponent(m)}`);
const bad = (m: string): never => redirect(`${BASE}?error=${encodeURIComponent(m)}`);

async function audit(org: string, actor: string, action: string, entity: string | null, reason: string) {
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Group',$2,$3,$4,'[]'::jsonb,$5)`,
    [org, action, entity, actor, reason]);
}

/** A group id that belongs to the caller's organization, or a refusal. */
async function ownGroup(org: string, id: string) {
  if (!isUuid(id)) bad('That group does not exist.');
  const g = (await pool.query(`SELECT id, name, parent_id, is_default FROM groups WHERE id=$1 AND organization_id=$2`, [id, org])).rows[0];
  if (!g) bad('That group does not exist.');
  return g;
}

export async function addGroup(formData: FormData) {
  const p = await requirePermission('group.manage');
  const name = String(formData.get('name') ?? '').trim().slice(0, 80);
  if (!name) bad('Name the group.');
  const parent = String(formData.get('parent_id') ?? '');
  if (parent) await ownGroup(p.organizationId, parent);
  const dup = (await pool.query(`SELECT 1 FROM groups WHERE organization_id=$1 AND lower(name)=lower($2) AND parent_id IS NOT DISTINCT FROM $3::uuid`, [p.organizationId, name, parent || null])).rowCount;
  if (dup) bad('A group with that name already exists at this level.');
  const g = (await pool.query(`INSERT INTO groups (organization_id, name, parent_id) VALUES ($1,$2,$3) RETURNING id`, [p.organizationId, name, parent || null])).rows[0];
  await audit(p.organizationId, p.membershipId, 'Created', g.id, `Group ${name} added`);
  revalidatePath(BASE); ok('Group added.');
}

export async function saveHeads(formData: FormData) {
  const p = await requirePermission('group.manage');
  const g = await ownGroup(p.organizationId, String(formData.get('group_id') ?? ''));
  const heads = formData.getAll('head').map(String).filter(isUuid);
  const sib = new Set(formData.getAll('sibling').map(String));
  const valid = (await pool.query(`SELECT id FROM user_org_memberships WHERE organization_id=$1 AND id = ANY($2::uuid[])`, [p.organizationId, heads])).rows.map((r) => r.id as string);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM group_heads WHERE group_id=$1`, [g.id]);
    for (const m of valid) await client.query(`INSERT INTO group_heads (group_id, membership_id, sibling_visibility) VALUES ($1,$2,$3)`, [g.id, m, sib.has(m)]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await audit(p.organizationId, p.membershipId, 'Heads changed', g.id, `${valid.length} head(s) for ${g.name}`);
  revalidatePath(BASE); ok('Heads saved.');
}

export async function addMembers(formData: FormData) {
  const p = await requirePermission('group.manage');
  const g = await ownGroup(p.organizationId, String(formData.get('group_id') ?? ''));
  const ids = formData.getAll('member').map(String).filter(isUuid);
  const valid = (await pool.query(`SELECT id FROM user_org_memberships WHERE organization_id=$1 AND id = ANY($2::uuid[])`, [p.organizationId, ids])).rows.map((r) => r.id as string);
  if (!valid.length) bad('Choose at least one person.');
  for (const m of valid) await pool.query(`INSERT INTO group_members (group_id, membership_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [g.id, m]);
  await audit(p.organizationId, p.membershipId, 'Members added', g.id, `${valid.length} added to ${g.name}`);
  revalidatePath(BASE); ok(`${valid.length} added.`);
}

export async function removeMember(formData: FormData) {
  const p = await requirePermission('group.manage');
  const g = await ownGroup(p.organizationId, String(formData.get('group_id') ?? ''));
  const m = String(formData.get('membership_id') ?? '');
  if (!isUuid(m)) bad('That person is not in the group.');
  await pool.query(`DELETE FROM group_members WHERE group_id=$1 AND membership_id=$2`, [g.id, m]);
  await audit(p.organizationId, p.membershipId, 'Member removed', g.id, `Removed from ${g.name}`);
  revalidatePath(BASE); ok('Removed from the group.');
}

export async function renameGroup(formData: FormData) {
  const p = await requirePermission('group.manage');
  const g = await ownGroup(p.organizationId, String(formData.get('group_id') ?? ''));
  const name = String(formData.get('name') ?? '').trim().slice(0, 80);
  if (!name) bad('Name the group.');
  const dup = (await pool.query(`SELECT 1 FROM groups WHERE organization_id=$1 AND lower(name)=lower($2) AND parent_id IS NOT DISTINCT FROM $3::uuid AND id<>$4`, [p.organizationId, name, g.parent_id, g.id])).rowCount;
  if (dup) bad('A group with that name already exists at this level.');
  await pool.query(`UPDATE groups SET name=$2 WHERE id=$1`, [g.id, name]);
  await audit(p.organizationId, p.membershipId, 'Renamed', g.id, `${g.name} to ${name}`);
  revalidatePath(BASE); ok('Group renamed.');
}

export async function deleteGroup(formData: FormData) {
  const p = await requirePermission('group.manage');
  const g = await ownGroup(p.organizationId, String(formData.get('group_id') ?? ''));
  if (g.is_default) bad('The default group cannot be deleted.');
  const kids = (await pool.query(`SELECT 1 FROM groups WHERE parent_id=$1`, [g.id])).rowCount;
  if (kids) bad('Move or delete the groups inside it first.');
  await pool.query(`DELETE FROM groups WHERE id=$1`, [g.id]);
  await audit(p.organizationId, p.membershipId, 'Deleted', g.id, `Group ${g.name} deleted`);
  revalidatePath(BASE); ok('Group deleted.');
}
