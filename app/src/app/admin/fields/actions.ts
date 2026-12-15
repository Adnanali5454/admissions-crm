'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { FIELD_TYPES, CONTEXTS, PII_CLASSES } from './constants';

/**
 * The field registry.
 *
 * One registry, many surfaces. The screen explained that and then offered no way to
 * add a field, change which surfaces show it, or retire one — which meant the org's
 * own vocabulary was frozen at whatever the seed created.
 */


function bad(msg: string): never {
  redirect('/admin/fields?error=' + encodeURIComponent(msg));
}

export async function addField(formData: FormData) {
  const p = await requirePermission('config.manage');
  const label = String(formData.get('label') ?? '').trim();
  const key = String(formData.get('key') ?? '').trim().toLowerCase();
  const type = String(formData.get('type') ?? '');
  const piiClass = String(formData.get('piiClass') ?? 'none');
  const contexts = formData.getAll('contexts').map(String).filter((c) => (CONTEXTS as readonly string[]).includes(c));

  if (!label) bad('A field needs a label.');
  // The key is immutable once written and is used as a path, so it is validated to the
  // same shape the schema documents rather than sanitised silently.
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(key)) {
    bad('The key must start with a letter and contain only lowercase letters, numbers and underscores (max 48).');
  }
  if (!(FIELD_TYPES as readonly string[]).includes(type)) bad('Unknown field type.');
  if (!(PII_CLASSES as readonly string[]).includes(piiClass)) bad('Unknown PII class.');
  if (!contexts.length) bad('A field must appear on at least one surface.');

  const clash = await pool.query(
    `SELECT 1 FROM fields WHERE organization_id=$1 AND key=$2`, [p.organizationId, key]);
  if (clash.rowCount) bad(`A field with the key "${key}" already exists.`);

  const row = (await pool.query(
    `INSERT INTO fields (organization_id, key, label, type, contexts, pii_class)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING id`,
    [p.organizationId, key, label, type, JSON.stringify(contexts), piiClass])).rows[0];

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Field','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId,
      JSON.stringify([{ field: 'key', from: null, to: key }, { field: 'type', from: null, to: type }])]);

  revalidatePath('/admin/fields');
  revalidatePath('/leads/new');
}

export async function updateField(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown field.');

  const before = (await pool.query(
    `SELECT * FROM fields WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!before) bad('That field is not in this organization.');

  const label = String(formData.get('label') ?? '').trim() || before.label;
  const piiClass = String(formData.get('piiClass') ?? before.pii_class);
  if (!(PII_CLASSES as readonly string[]).includes(piiClass)) bad('Unknown PII class.');
  const contexts = formData.getAll('contexts').map(String).filter((c) => (CONTEXTS as readonly string[]).includes(c));
  const active = formData.get('active') === 'on';

  // A system field is part of how the product works, not org vocabulary: it may be
  // relabelled and resurfaced, but not deactivated out from under the code using it.
  if (before.is_system && !active) bad(`"${before.label}" is a system field and cannot be deactivated.`);
  if (!contexts.length && active) bad('An active field must appear on at least one surface.');

  await pool.query(
    `UPDATE fields SET label=$3, contexts=$4::jsonb, pii_class=$5, active=$6
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, label, JSON.stringify(contexts), piiClass, active]);

  const changed: unknown[] = [];
  for (const [field, from, to] of [
    ['label', before.label, label],
    ['contexts', (before.contexts ?? []).join(','), contexts.join(',')],
    ['pii_class', before.pii_class, piiClass],
    ['active', before.active, active],
  ] as [string, unknown, unknown][]) if (String(from) !== String(to)) changed.push({ field, from, to });

  if (changed.length) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Field','Updated',$2,$3,$4::jsonb)`,
      [p.organizationId, id, p.membershipId, JSON.stringify(changed)]);
  }

  revalidatePath('/admin/fields');
  revalidatePath('/leads/new');
}

/* ──────────────────────────── field groups ────────────────────────────
 *
 * The product we replaced gave this its own admin screen — a list of five names
 * and a drag handle — and stored the sequence implicitly as array position. Two
 * administrators reordering at the same time silently overwrote each other, and
 * the screen offered no delete at all, so an unused group stayed on the lead edit
 * page forever.
 *
 * Here the order is an explicit integer, a group can be removed once it is empty,
 * and the whole thing is a panel on the Fields screen rather than a second route
 * for the same concept.
 */

/** Create a group, or rename one. Sequence is assigned, never guessed. */
export async function saveFieldGroup(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const collapsed = formData.get('collapsed') === 'on';
  if (!name) bad('Give the group a name.');
  if (name.length > 60) bad('That group name is too long for a section heading.');

  const clash = (await pool.query(
    `SELECT id FROM field_groups
      WHERE organization_id=$1 AND lower(name)=lower($2) AND id <> $3::uuid`,
    [p.organizationId, name, isUuid(id) ? id : '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) bad(`There is already a group called "${name}".`);

  if (isUuid(id)) {
    const before = (await pool.query(
      `SELECT name, collapsed_by_default FROM field_groups WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId])).rows[0];
    if (!before) bad('That group is not in this organization.');
    await pool.query(
      `UPDATE field_groups SET name=$3, collapsed_by_default=$4 WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, name, collapsed]);
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Field Group','Updated',$2,$3,$4::jsonb)`,
      [p.organizationId, id, p.membershipId,
       JSON.stringify([{ field: 'name', from: before.name, to: name },
                       { field: 'collapsed', from: before.collapsed_by_default, to: collapsed }])]);
  } else {
    // Appended at the end rather than inserted at a guessed position: a new group
    // arriving in the middle of a form somebody is used to is a surprise.
    const next = (await pool.query(
      `SELECT coalesce(max(sort_order), -1) + 1 AS n FROM field_groups WHERE organization_id=$1`,
      [p.organizationId])).rows[0].n;
    const row = (await pool.query(
      `INSERT INTO field_groups (organization_id, name, sort_order, collapsed_by_default)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      [p.organizationId, name, next, collapsed])).rows[0];
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Field Group','Created',$2,$3,$4::jsonb)`,
      [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', to: name }])]);
  }

  revalidatePath('/admin/fields');
  revalidatePath('/leads/new');
  redirect('/admin/fields?groups=1');
}

/**
 * Move a group one place up or down.
 *
 * Two UPDATEs inside one transaction that swap the two sort_order values, rather
 * than rewriting the whole sequence. Rewriting the sequence is what makes two
 * concurrent reorders produce a list neither administrator asked for.
 */
export async function moveFieldGroup(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const dir = String(formData.get('dir') ?? 'up') === 'down' ? 'down' : 'up';
  if (!isUuid(id)) bad('Unknown group.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const me = (await client.query(
      `SELECT id, sort_order FROM field_groups WHERE id=$1 AND organization_id=$2 FOR UPDATE`,
      [id, p.organizationId])).rows[0];
    if (!me) { await client.query('ROLLBACK'); bad('That group is not in this organization.'); }

    const neighbour = (await client.query(
      `SELECT id, sort_order FROM field_groups
        WHERE organization_id=$1 AND sort_order ${dir === 'up' ? '<' : '>'} $2
        ORDER BY sort_order ${dir === 'up' ? 'DESC' : 'ASC'} LIMIT 1 FOR UPDATE`,
      [p.organizationId, me.sort_order])).rows[0];
    // Already at the end. Not an error — the button simply does nothing, which is
    // what somebody clicking it at the top of the list expects.
    if (!neighbour) { await client.query('COMMIT'); revalidatePath('/admin/fields'); redirect('/admin/fields?groups=1'); }

    await client.query(`UPDATE field_groups SET sort_order=$2 WHERE id=$1`, [me.id, neighbour.sort_order]);
    await client.query(`UPDATE field_groups SET sort_order=$2 WHERE id=$1`, [neighbour.id, me.sort_order]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e && typeof e === 'object' && 'digest' in e) throw e;   // a redirect, not a failure
    throw e;
  } finally {
    client.release();
  }

  revalidatePath('/admin/fields');
  revalidatePath('/leads/new');
  redirect('/admin/fields?groups=1');
}

/**
 * Remove a group, but only once nothing is in it.
 *
 * Deleting a group that still holds fields would leave them ungrouped without
 * anybody choosing that, so the refusal names the count and leaves the decision
 * with the person.
 */
export async function deleteFieldGroup(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown group.');

  const g = (await pool.query(
    `SELECT name FROM field_groups WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!g) bad('That group is not in this organization.');

  const inUse = Number((await pool.query(
    `SELECT count(*)::int AS n FROM fields WHERE group_id=$1`, [id])).rows[0].n);
  if (inUse) {
    bad(`"${g.name}" still holds ${inUse} field${inUse === 1 ? '' : 's'}. Move them to another group first.`);
  }

  await pool.query(`DELETE FROM field_groups WHERE id=$1 AND organization_id=$2`, [id, p.organizationId]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Field Group','Deleted',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', from: g.name }])]);

  revalidatePath('/admin/fields');
  revalidatePath('/leads/new');
  redirect('/admin/fields?groups=1');
}

/** Move a field into a group — the other half of grouping, and the half that was missing. */
export async function setFieldGroup(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const groupId = String(formData.get('groupId') ?? '').trim();
  if (!isUuid(id)) bad('Unknown field.');

  const target = groupId && isUuid(groupId) ? groupId : null;
  if (target) {
    const ok = (await pool.query(
      `SELECT id FROM field_groups WHERE id=$1 AND organization_id=$2`, [target, p.organizationId])).rows[0];
    if (!ok) bad('That group is not in this organization.');
  }

  const before = (await pool.query(
    `SELECT label, group_id FROM fields WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!before) bad('That field is not in this organization.');

  await pool.query(`UPDATE fields SET group_id=$3 WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, target]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Field','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId,
     JSON.stringify([{ field: 'group_id', from: before.group_id, to: target }])]);

  revalidatePath('/admin/fields');
  revalidatePath('/leads/new');
  redirect('/admin/fields?groups=1');
}
