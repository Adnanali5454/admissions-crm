'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * The roster.
 *
 * Pause and suspend existed; inviting someone, changing their role and changing who
 * they report to did not — and the reporting line is what 'team' scope is built on,
 * so a manager's visibility could not be corrected without a database client.
 */

function bad(msg: string): never {
  redirect('/admin/users?error=' + encodeURIComponent(msg));
}

export async function inviteUser(formData: FormData) {
  const p = await requirePermission('user.manage');
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const firstName = String(formData.get('firstName') ?? '').trim();
  const lastName = String(formData.get('lastName') ?? '').trim() || null;
  const roleId = String(formData.get('roleId') ?? '');

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('That does not look like an email address.');
  if (!firstName) bad('A first name is required.');
  if (!isUuid(roleId)) bad('Pick a role.');

  const role = await pool.query(
    `SELECT 1 FROM roles WHERE id=$1 AND organization_id=$2`, [roleId, p.organizationId]);
  if (!role.rowCount) bad('That role is not in this organization.');

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    // A person may already exist from another organization; the account is shared,
    // the membership is not.
    let user = (await c.query(`SELECT id FROM users WHERE lower(email)=$1`, [email])).rows[0];
    if (!user) {
      user = (await c.query(
        `INSERT INTO users (email, first_name, last_name) VALUES ($1,$2,$3) RETURNING id`,
        [email, firstName, lastName])).rows[0];
    }
    const existing = await c.query(
      `SELECT 1 FROM user_org_memberships WHERE user_id=$1 AND organization_id=$2`,
      [user.id, p.organizationId]);
    if (existing.rowCount) {
      await c.query('ROLLBACK');
      bad(`${email} is already a member of this organization.`);
    }
    const mem = (await c.query(
      `INSERT INTO user_org_memberships (user_id, organization_id, role_id, state)
       VALUES ($1,$2,$3,'active') RETURNING id`,
      [user.id, p.organizationId, roleId])).rows[0];
    await c.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'User','Created',$2,$3,$4::jsonb,'invited')`,
      [p.organizationId, mem.id, p.membershipId,
        JSON.stringify([{ field: 'email', from: null, to: email }])]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }

  // No password is set here. Handing out credentials is not this screen's job, and a
  // member with no password_hash simply cannot sign in until one is provisioned.
  revalidatePath('/admin/users');
}

export async function changeMembership(formData: FormData) {
  const p = await requirePermission('user.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown member.');

  const before = (await pool.query(
    `SELECT role_id, manager_membership_id FROM user_org_memberships
      WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!before) bad('That member is not in this organization.');

  const roleId = String(formData.get('roleId') ?? '') || before.role_id;
  const managerRaw = String(formData.get('managerId') ?? '');
  const managerId = managerRaw && isUuid(managerRaw) ? managerRaw : null;

  if (!isUuid(roleId)) bad('Pick a role.');
  const role = await pool.query(
    `SELECT 1 FROM roles WHERE id=$1 AND organization_id=$2`, [roleId, p.organizationId]);
  if (!role.rowCount) bad('That role is not in this organization.');

  if (managerId) {
    if (managerId === id) bad('Somebody cannot report to themselves.');
    const mgr = await pool.query(
      `SELECT 1 FROM user_org_memberships WHERE id=$1 AND organization_id=$2 AND state='active'`,
      [managerId, p.organizationId]);
    if (!mgr.rowCount) bad('That manager is not an active member of this organization.');
    // 'team' scope walks the reporting line, so a cycle there would be a query that
    // never terminates, or worse, one that silently returns the wrong book.
    let cursor: string | null = managerId;
    for (let i = 0; i < 64 && cursor; i++) {
      if (cursor === id) bad('That would create a reporting loop.');
      cursor = (await pool.query(
        `SELECT manager_membership_id FROM user_org_memberships WHERE id=$1`,
        [cursor])).rows[0]?.manager_membership_id ?? null;
    }
  }

  await pool.query(
    `UPDATE user_org_memberships SET role_id=$3, manager_membership_id=$4
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, roleId, managerId]);

  const changes: unknown[] = [];
  if (before.role_id !== roleId) changes.push({ field: 'role', from: before.role_id, to: roleId });
  if ((before.manager_membership_id ?? null) !== managerId) {
    changes.push({ field: 'manager', from: before.manager_membership_id, to: managerId });
  }
  if (changes.length) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'User','Updated',$2,$3,$4::jsonb)`,
      [p.organizationId, id, p.membershipId, JSON.stringify(changes)]);
  }
  revalidatePath('/admin/users');
}

/**
 * Allocation share, duty, capacity, which stages someone may see, and how many messages they
 * may send. A share of zero pauses new leads AND re-enquiries — the old product's "zero" still
 * collected re-enquiries because the two were separate rules.
 */
export async function saveLimits(formData: FormData) {
  const p = await requirePermission('user.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown member.');
  const num = (k: string) => { const v = String(formData.get(k) ?? '').trim(); return v === '' ? null : Math.max(0, Math.trunc(Number(v) || 0)); };
  const weight = num('weight') ?? 1;
  const limits: Record<string, Record<string, number>> = {};
  for (const ch of ['whatsapp', 'sms', 'email']) {
    const o: Record<string, number> = {};
    for (const per of ['day', 'week', 'month']) { const v = num(`${ch}_${per}`); if (v) o[per] = v; }
    if (Object.keys(o).length) limits[ch] = o;
  }
  const stages = formData.getAll('stages').map(String).filter(isUuid);
  const before = (await pool.query(
    `SELECT allocation_weight, on_duty, max_open_leads FROM user_org_memberships WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!before) bad('That member is not in this organisation.');
  await pool.query(
    `UPDATE user_org_memberships SET allocation_weight=$3, on_duty=$4, max_open_leads=$5, accessible_stage_ids=$6::jsonb,
            message_limits=$7::jsonb WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, weight, formData.get('on_duty') === 'on', num('max_open'), JSON.stringify(stages), JSON.stringify(limits)]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'User','Updated',$2,$3,$4::jsonb,'allocation and limits')`,
    [p.organizationId, id, p.membershipId, JSON.stringify([
      { field: 'allocation_weight', from: before.allocation_weight, to: weight },
      { field: 'on_duty', from: before.on_duty, to: formData.get('on_duty') === 'on' },
    ])]);
  revalidatePath('/admin/users');
  redirect('/admin/users');
}
