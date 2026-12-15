'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { loadCatalogue, validateConditionSet, type ConditionSet } from '@/lib/conditions';
import { loadColumns } from '@/lib/leads/column-prefs';

/**
 * Saved views.
 *
 * A view is nothing more than a named condition set, stored against the one
 * condition language the whole system speaks. That is deliberate: the view a
 * counsellor works from and the audience an automation acts on are then the same
 * definition, not two hand-written approximations of the same idea that drift.
 *
 * Two rules are enforced server side rather than in the UI:
 *  - a condition set is validated against this org's field catalogue before it is
 *    stored, so a view can never name a field that does not exist;
 *  - sharing a view org-wide needs `report.manage`. Anyone who can see leads may
 *    keep private views of their own; publishing one to the whole team is an act
 *    with blast radius and is permissioned accordingly.
 */

function parseConditions(raw: FormDataEntryValue | null): ConditionSet {
  const text = String(raw ?? '').trim();
  if (!text) return { any: [] };
  try {
    const parsed = JSON.parse(text) as ConditionSet;
    if (!parsed || !Array.isArray(parsed.any)) return { any: [] };
    // Empty groups are dropped rather than stored: a group with no conditions
    // compiles to TRUE and would silently widen the view to every lead.
    return { any: parsed.any.filter((g) => Array.isArray(g.all) && g.all.length > 0) };
  } catch {
    return { any: [] };
  }
}

export async function saveView(formData: FormData) {
  const p = await requirePermission('lead.view');
  const name = String(formData.get('name') ?? '').trim().slice(0, 80);
  const wantShared = formData.get('shared') === 'on';
  const conditions = parseConditions(formData.get('conditions'));
  const existingId = String(formData.get('viewId') ?? '').trim();

  if (!name) redirect('/leads?viewError=' + encodeURIComponent('A view needs a name.'));
  if (conditions.any.length === 0) {
    redirect('/leads?viewError=' + encodeURIComponent('Add at least one condition before saving a view.'));
  }

  const issues = validateConditionSet(conditions, await loadCatalogue(p.organizationId));
  if (issues.length) {
    redirect('/leads?viewError=' + encodeURIComponent(issues.map((i) => i.message).join(' ')));
  }

  const isShared = wantShared && p.permissions.has('report.manage');
  // A view remembers the columns it was saved with, so opening it shows the same table the author saw.
  const columns = await loadColumns(p.membershipId, p.organizationId);

  let id = existingId;
  if (existingId) {
    // Updating an existing view: only the owner of a personal view, or someone who
    // may publish shared views, can change one.
    const row = (await pool.query(
      `SELECT id, owner_id, is_shared, is_system FROM saved_views
        WHERE id=$1 AND organization_id=$2 AND entity='lead'`,
      [existingId, p.organizationId],
    )).rows[0];
    if (!row || row.is_system) redirect('/leads?viewError=' + encodeURIComponent('That view cannot be changed.'));
    const mayEdit = row.owner_id === p.membershipId || p.permissions.has('report.manage');
    if (!mayEdit) redirect('/leads?viewError=' + encodeURIComponent('You can only change views you own.'));
    await pool.query(
      `UPDATE saved_views SET name=$2, conditions=$3::jsonb, is_shared=$4, columns=$5::jsonb WHERE id=$1`,
      [existingId, name, JSON.stringify(conditions), isShared, JSON.stringify(columns)],
    );
  } else {
    id = (await pool.query(
      `INSERT INTO saved_views (organization_id, name, entity, conditions, owner_id, is_shared, columns)
       VALUES ($1,$2,'lead',$3::jsonb,$4,$5,$6::jsonb) RETURNING id`,
      [p.organizationId, name, JSON.stringify(conditions), p.membershipId, isShared, JSON.stringify(columns)],
    )).rows[0].id;
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Saved View',$2,$3,$4,$5::jsonb,$6)`,
    [p.organizationId, existingId ? 'Updated' : 'Created', id, p.membershipId,
      JSON.stringify([
        { field: 'name', to: name },
        { field: 'is_shared', to: isShared },
        { field: 'conditions', to: `${conditions.any.length} group(s)` },
      ]),
      isShared ? 'shared with the team' : 'personal view'],
  );

  revalidatePath('/leads');
  redirect(`/leads?view=${id}`);
}

export async function deleteView(formData: FormData) {
  const p = await requirePermission('lead.view');
  const id = String(formData.get('viewId') ?? '').trim();
  if (!id) redirect('/leads');

  const row = (await pool.query(
    `SELECT id, name, owner_id, is_shared, is_system FROM saved_views
      WHERE id=$1 AND organization_id=$2 AND entity='lead'`,
    [id, p.organizationId],
  )).rows[0];
  if (!row) redirect('/leads');
  if (row.is_system) redirect('/leads?viewError=' + encodeURIComponent('Built-in views cannot be deleted.'));

  const mayDelete = row.owner_id === p.membershipId
    || (row.is_shared && p.permissions.has('report.manage'))
    || p.permissions.has('config.manage');
  if (!mayDelete) redirect('/leads?viewError=' + encodeURIComponent('You can only delete views you own.'));

  await pool.query(`DELETE FROM saved_views WHERE id=$1`, [id]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Saved View','Deleted',$2,$3,$4::jsonb,'view deleted from the leads list')`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', from: row.name, to: null }])],
  );

  revalidatePath('/leads');
  redirect('/leads');
}

async function viewAccess(p: Awaited<ReturnType<typeof requirePermission>>, id: string) {
  const row = (await pool.query(
    `SELECT id, name, owner_id, is_shared, is_system, conditions, columns FROM saved_views
      WHERE id=$1 AND organization_id=$2 AND entity='lead'`, [id, p.organizationId])).rows[0];
  if (!row) redirect('/leads?viewError=' + encodeURIComponent('That view does not exist.'));
  const visible = row.is_shared || row.is_system || row.owner_id === p.membershipId || row.owner_id === null;
  if (!visible) redirect('/leads?viewError=' + encodeURIComponent('That view is not available to you.'));
  return row;
}

/** A personal copy of any view you can see, to change without touching the original. */
export async function duplicateView(formData: FormData) {
  const p = await requirePermission('lead.view');
  const src = await viewAccess(p, String(formData.get('viewId') ?? '').trim());
  const id = (await pool.query(
    `INSERT INTO saved_views (organization_id, name, entity, conditions, owner_id, is_shared, columns)
     VALUES ($1,$2,'lead',$3::jsonb,$4,false,$5::jsonb) RETURNING id`,
    [p.organizationId, `${String(src.name).slice(0, 70)} (copy)`, JSON.stringify(src.conditions ?? { any: [] }), p.membershipId,
      src.columns ? JSON.stringify(src.columns) : null])).rows[0].id;
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Saved View','Duplicated',$2,$3,$4::jsonb,'copied from another view')`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'copied_from', to: src.name }])]);
  revalidatePath('/leads');
  redirect(`/leads?view=${id}`);
}

export async function renameView(formData: FormData) {
  const p = await requirePermission('lead.view');
  const row = await viewAccess(p, String(formData.get('viewId') ?? '').trim());
  const name = String(formData.get('name') ?? '').trim().slice(0, 80);
  if (!name) redirect(`/leads?view=${row.id}&viewError=` + encodeURIComponent('A view needs a name.'));
  if (row.is_system || !(row.owner_id === p.membershipId || p.permissions.has('report.manage'))) {
    redirect(`/leads?view=${row.id}&viewError=` + encodeURIComponent('You can only rename views you own.'));
  }
  await pool.query(`UPDATE saved_views SET name=$2 WHERE id=$1`, [row.id, name]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Saved View','Updated',$2,$3,$4::jsonb,'renamed')`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', from: row.name, to: name }])]);
  revalidatePath('/leads');
  redirect(`/leads?view=${row.id}`);
}

/** Share a view with the team, or take it back to personal. Publishing needs report.manage; taking back needs ownership or the same. */
export async function setViewVisibility(formData: FormData) {
  const p = await requirePermission('lead.view');
  const row = await viewAccess(p, String(formData.get('viewId') ?? '').trim());
  const share = String(formData.get('share') ?? '') === '1';
  const mayChange = !row.is_system && (share ? p.permissions.has('report.manage') : (row.owner_id === p.membershipId || p.permissions.has('report.manage')));
  if (!mayChange) redirect(`/leads?view=${row.id}&viewError=` + encodeURIComponent(share ? 'Sharing a view with the team needs permission to manage reports.' : 'You can only change views you own.'));
  await pool.query(`UPDATE saved_views SET is_shared=$2 WHERE id=$1`, [row.id, share]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Saved View','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'is_shared', from: row.is_shared, to: share }]), share ? 'shared with the team' : 'made personal']);
  revalidatePath('/leads');
  redirect(`/leads?view=${row.id}`);
}
