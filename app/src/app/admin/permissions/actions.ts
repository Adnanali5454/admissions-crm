'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * The role matrix.
 *
 * The screen showed exactly who could do what and offered no way to change it, so the
 * only route to granting a permission was a database client. Two safeguards are built
 * in here because a permissions editor is the one screen that can lock everyone out:
 * a role may not remove its own holder's ability to manage roles, and the last role
 * that can manage configuration cannot be stripped of it.
 */

const SCOPES = ['own', 'team', 'org'] as const;

function bad(msg: string): never {
  redirect('/admin/permissions?error=' + encodeURIComponent(msg));
}

export async function saveRolePermissions(formData: FormData) {
  const p = await requirePermission('user.manage');
  const roleId = String(formData.get('roleId') ?? '');
  if (!isUuid(roleId)) bad('Unknown role.');

  const role = (await pool.query(
    `SELECT id, name FROM roles WHERE id=$1 AND organization_id=$2`, [roleId, p.organizationId])).rows[0];
  if (!role) bad('That role is not in this organization.');

  const known = new Set((await pool.query(`SELECT id FROM permissions`)).rows.map((r) => r.id));
  const granted = formData.getAll('permissions').map(String).filter((x) => known.has(x));

  // Scope is submitted per permission as scope:<permission-id>.
  const scopeFor = (perm: string) => {
    const v = String(formData.get(`scope:${perm}`) ?? 'own');
    return (SCOPES as readonly string[]).includes(v) ? v : 'own';
  };

  // Do not let an administrator remove the last way back in.
  if (!granted.includes('user.manage')) {
    const others = await pool.query(
      `SELECT count(*)::int AS n FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
        WHERE r.organization_id=$1 AND rp.permission_id='user.manage' AND rp.role_id <> $2`,
      [p.organizationId, roleId]);
    if (Number(others.rows[0].n) === 0) {
      bad('This is the only role that can manage roles. Grant it to another role first.');
    }
  }
  if (roleId === (await pool.query(
    `SELECT role_id FROM user_org_memberships WHERE id=$1`, [p.membershipId])).rows[0]?.role_id
    && !granted.includes('user.manage')) {
    bad('You cannot remove role management from your own role.');
  }

  const before = (await pool.query(
    `SELECT permission_id, scope FROM role_permissions WHERE role_id=$1`, [roleId])).rows;

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`DELETE FROM role_permissions WHERE role_id=$1`, [roleId]);
    for (const perm of granted) {
      await c.query(
        `INSERT INTO role_permissions (role_id, permission_id, scope) VALUES ($1,$2,$3)`,
        [roleId, perm, scopeFor(perm)]);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }

  const was = new Map(before.map((b) => [b.permission_id, b.scope]));
  const changes: unknown[] = [];
  for (const perm of granted) {
    if (!was.has(perm)) changes.push({ field: perm, from: null, to: scopeFor(perm) });
    else if (was.get(perm) !== scopeFor(perm)) changes.push({ field: perm, from: was.get(perm), to: scopeFor(perm) });
  }
  for (const [perm, scope] of was) if (!granted.includes(perm)) changes.push({ field: perm, from: scope, to: null });

  if (changes.length) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Role','Updated',$2,$3,$4::jsonb,$5)`,
      [p.organizationId, roleId, p.membershipId, JSON.stringify(changes), `role "${role.name}" permissions changed`]);
  }

  revalidatePath('/admin/permissions');
}

export async function addRole(formData: FormData) {
  const p = await requirePermission('user.manage');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) bad('A role needs a name.');
  const clash = await pool.query(
    `SELECT 1 FROM roles WHERE organization_id=$1 AND lower(name)=lower($2)`, [p.organizationId, name]);
  if (clash.rowCount) bad(`A role called "${name}" already exists.`);

  const row = (await pool.query(
    `INSERT INTO roles (organization_id, name) VALUES ($1,$2) RETURNING id`,
    [p.organizationId, name])).rows[0];
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Role','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', from: null, to: name }])]);
  revalidatePath('/admin/permissions');
}

/**
 * Save a role the way edMission's editor does: name, description, and the ticked
 * permissions of its catalogue. role_permissions is then derived from the ticks by
 * edm_sync_role(); the Custom extras (permissions no catalogue entry maps to) and the
 * record scope arrive as their own fields and are written after the sync.
 */
export async function saveEdmRole(formData: FormData) {
  const p = await requirePermission('user.manage');
  const roleId = String(formData.get('roleId') ?? '');
  if (!isUuid(roleId)) bad('Unknown role.');
  const role = (await pool.query(
    `SELECT id, name FROM roles WHERE id=$1 AND organization_id=$2`, [roleId, p.organizationId])).rows[0];
  if (!role) bad('That role is not in this organization.');

  const name = String(formData.get('name') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim();
  if (!name) bad('A role needs a name.');
  if (name.toLowerCase() !== String(role.name).toLowerCase()) {
    const clash = await pool.query(
      `SELECT 1 FROM roles WHERE organization_id=$1 AND lower(name)=lower($2) AND id<>$3`, [p.organizationId, name, roleId]);
    if (clash.rowCount) bad(`A role called "${name}" already exists.`);
  }

  const catalogue = (await pool.query(`SELECT id, maps_to FROM edm_permissions`)).rows;
  const known = new Set(catalogue.map((c) => c.id as string));
  const ticked = formData.getAll('edm').map(String).filter((x) => known.has(x));
  const mappedAll = new Set(catalogue.flatMap((c) => c.maps_to as string[]));
  const extras = formData.getAll('extra').map(String).filter((x) => !mappedAll.has(x));
  const validScope = (v: unknown) => (SCOPES as readonly string[]).includes(String(v)) ? String(v) : null;
  // The lead.view scope governs record visibility; permissions granted for the first time follow it.
  const scope = validScope(formData.get('scope:lead.view')) ?? 'own';

  const wantsUsers = ticked.some((id) => (catalogue.find((c) => c.id === id)?.maps_to as string[]).includes('user.manage'));
  if (!wantsUsers) {
    const others = await pool.query(
      `SELECT count(*)::int AS n FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
        WHERE r.organization_id=$1 AND rp.permission_id='user.manage' AND rp.role_id <> $2`, [p.organizationId, roleId]);
    if (Number(others.rows[0].n) === 0) bad('This is the only role that can manage roles. Grant it to another role first.');
    const mine = (await pool.query(`SELECT role_id FROM user_org_memberships WHERE id=$1`, [p.membershipId])).rows[0]?.role_id;
    if (mine === roleId) bad('You cannot remove role management from your own role.');
  }

  const before = (await pool.query(
    `SELECT permission_id, scope FROM role_permissions WHERE role_id=$1`, [roleId])).rows;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`UPDATE roles SET name=$2, description=$3 WHERE id=$1`, [roleId, name, description || null]);
    await c.query(`DELETE FROM role_edm_permissions WHERE role_id=$1`, [roleId]);
    for (const id of ticked) await c.query(`INSERT INTO role_edm_permissions (role_id, edm_permission_id) VALUES ($1,$2)`, [roleId, id]);
    // Extras: drop every unmapped permission this role had, then grant what was ticked.
    await c.query(`DELETE FROM role_permissions WHERE role_id=$1 AND NOT (permission_id = ANY($2::text[]))`, [roleId, [...mappedAll]]);
    for (const x of extras) {
      await c.query(`INSERT INTO role_permissions (role_id, permission_id, scope) SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM permissions WHERE id=$2) ON CONFLICT DO NOTHING`, [roleId, x, scope]);
    }
    await c.query(`SELECT edm_sync_role($1)`, [roleId]);
    // Permissions that already existed keep the scope chosen for them; new grants follow lead.view.
    const had = new Set(before.map((b) => b.permission_id as string));
    const nowRows = (await c.query(`SELECT permission_id FROM role_permissions WHERE role_id=$1`, [roleId])).rows;
    for (const r of nowRows) {
      const perm = r.permission_id as string;
      const chosen = perm === 'lead.view' ? scope : had.has(perm) ? validScope(formData.get(`scope:${perm}`)) ?? scope : scope;
      await c.query(`UPDATE role_permissions SET scope=$3 WHERE role_id=$1 AND permission_id=$2`, [roleId, perm, chosen]);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }

  const after = (await pool.query(`SELECT permission_id, scope FROM role_permissions WHERE role_id=$1`, [roleId])).rows;
  const was = new Map(before.map((b) => [b.permission_id as string, b.scope as string]));
  const now = new Map(after.map((b) => [b.permission_id as string, b.scope as string]));
  const changes: unknown[] = [];
  for (const [perm, sc] of now) if (was.get(perm) !== sc) changes.push({ field: perm, from: was.get(perm) ?? null, to: sc });
  for (const [perm, sc] of was) if (!now.has(perm)) changes.push({ field: perm, from: sc, to: null });
  if (name !== role.name) changes.push({ field: 'name', from: role.name, to: name });
  if (changes.length) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Role','Updated',$2,$3,$4::jsonb,$5)`,
      [p.organizationId, roleId, p.membershipId, JSON.stringify(changes), `role "${name}" permissions changed`]);
  }
  revalidatePath('/admin/permissions');
  redirect(`/admin/permissions?role=${roleId}&saved=1`);
}

export async function duplicateRole(formData: FormData) {
  const p = await requirePermission('user.manage');
  const roleId = String(formData.get('roleId') ?? '');
  if (!isUuid(roleId)) bad('Unknown role.');
  const src = (await pool.query(
    `SELECT name, user_type, description FROM roles WHERE id=$1 AND organization_id=$2`, [roleId, p.organizationId])).rows[0];
  if (!src) bad('That role is not in this organization.');
  let name = `${src.name} (Copy)`;
  for (let i = 2; (await pool.query(`SELECT 1 FROM roles WHERE organization_id=$1 AND lower(name)=lower($2)`, [p.organizationId, name])).rowCount; i++) name = `${src.name} (Copy ${i})`;
  const c = await pool.connect();
  let id: string;
  try {
    await c.query('BEGIN');
    id = (await c.query(
      `INSERT INTO roles (organization_id, name, user_type, description) VALUES ($1,$2,$3,$4) RETURNING id`,
      [p.organizationId, name, src.user_type, src.description])).rows[0].id;
    await c.query(`INSERT INTO role_permissions (role_id, permission_id, scope) SELECT $2, permission_id, scope FROM role_permissions WHERE role_id=$1`, [roleId, id]);
    await c.query(`INSERT INTO role_edm_permissions (role_id, edm_permission_id) SELECT $2, edm_permission_id FROM role_edm_permissions WHERE role_id=$1`, [roleId, id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Role','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', from: null, to: name }])]);
  revalidatePath('/admin/permissions');
  redirect(`/admin/permissions?role=${id}`);
}
