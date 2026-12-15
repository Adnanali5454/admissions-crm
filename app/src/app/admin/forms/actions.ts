'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { toSlug, CORE_FORM_FIELDS } from '@/lib/forms/definition';

/**
 * Building a public form.
 *
 * A form is a selection from the field registry and a set of decisions about where its
 * submissions land. Two of those decisions are enforced here rather than trusted to
 * the page: the attribution combination must be one this organization actually has and
 * has marked active, and the target stage and owner must belong to this organization.
 * A form is the one object in the product a stranger interacts with, so nothing it
 * carries may be taken on faith.
 */

const back = (id: string, msg: string, kind: 'error' | 'ok' = 'error'): never =>
  redirect(`/admin/forms?edit=${id}&${kind}=${encodeURIComponent(msg)}`);

function readFields(formData: FormData): { fieldId: string; required: boolean }[] {
  // Each candidate field arrives as three inputs: whether it is on the form, whether it
  // is required, and where it sits. Ordering by the position input keeps the builder
  // usable without any client-side drag-and-drop to go wrong.
  const chosen = new Set(formData.getAll('include').map(String));
  const required = new Set(formData.getAll('required').map(String));
  const rows: { fieldId: string; required: boolean; pos: number }[] = [];
  for (const id of chosen) {
    const pos = Number(formData.get(`pos.${id}`) ?? 999);
    rows.push({ fieldId: id, required: required.has(id), pos: Number.isFinite(pos) ? pos : 999 });
  }
  rows.sort((a, b) => a.pos - b.pos);
  return rows.map(({ fieldId, required: r }) => ({ fieldId, required: r }));
}

export async function saveForm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim().slice(0, 120);
  const headline = String(formData.get('headline') ?? '').trim().slice(0, 200);
  const wantSlug = toSlug(String(formData.get('slug') ?? '') || name);

  if (!name) back(id || 'new', 'A form needs an internal name.');
  if (!headline) back(id || 'new', 'A form needs a headline — it is the first thing anyone reads.');
  if (!wantSlug) back(id || 'new', 'A form needs a web address. Letters, numbers and dashes.');

  const fields = readFields(formData);
  if (!fields.length) back(id || 'new', 'Choose at least one field to ask for.');
  // A lead nobody can contact is not a lead, so the form has to collect a way to reach
  // one. Enforced here rather than only at submission time, where it would be too late
  // for the person who filled it in.
  if (!fields.some((f) => f.fieldId === 'phone' || f.fieldId === 'email')) {
    back(id || 'new', 'Include a phone number or an email address — otherwise a submission arrives with no way to reply to it.');
  }

  // Every referenced field must exist: a core column, or an active registry field in
  // this organization. This is the check that stops a crafted post binding a form to
  // another tenant's field id.
  const registry = new Set(((await pool.query(
    `SELECT id FROM fields WHERE organization_id=$1 AND active = true`, [p.organizationId])).rows)
    .map((r) => String(r.id)));
  for (const f of fields) {
    if (!CORE_FORM_FIELDS[f.fieldId] && !registry.has(f.fieldId)) {
      back(id || 'new', 'One of the chosen fields is not in this organization’s registry.');
    }
  }

  const groupId = String(formData.get('channelGroupId') ?? '') || null;
  if (groupId) {
    const ok = (await pool.query(
      `SELECT 1 FROM channel_groups WHERE id=$1 AND organization_id=$2 AND active = true`,
      [groupId, p.organizationId])).rowCount;
    if (!ok) back(id || 'new', 'That attribution combination is not available here.');
  }
  const stageId = String(formData.get('stageId') ?? '') || null;
  if (stageId) {
    const ok = (await pool.query(
      `SELECT 1 FROM stages WHERE id=$1 AND organization_id=$2`, [stageId, p.organizationId])).rowCount;
    if (!ok) back(id || 'new', 'That stage does not belong to this organization.');
  }
  const assigneeId = String(formData.get('assigneeId') ?? '') || null;
  if (assigneeId) {
    const ok = (await pool.query(
      `SELECT 1 FROM user_org_memberships WHERE id=$1 AND organization_id=$2 AND state='active'`,
      [assigneeId, p.organizationId])).rowCount;
    if (!ok) back(id || 'new', 'That owner is not an active member here.');
  }

  const redirectUrl = String(formData.get('redirectUrl') ?? '').trim() || null;
  if (redirectUrl && !/^https?:\/\//i.test(redirectUrl)) {
    back(id || 'new', 'A redirect must be a full http(s) address.');
  }

  const levelRaw = String(formData.get('taxonomyLevelOrdinal') ?? '').trim();
  const level = levelRaw === '' ? null : Number(levelRaw);

  const values = [
    p.organizationId, wantSlug, name, headline,
    String(formData.get('intro') ?? '').trim() || null,
    String(formData.get('submitLabel') ?? '').trim() || 'Submit',
    JSON.stringify(fields),
    groupId,
    String(formData.get('campaign') ?? '').trim() || null,
    stageId, assigneeId, level,
    String(formData.get('consentText') ?? '').trim() || 'I agree to be contacted about this enquiry.',
    String(formData.get('successHeadline') ?? '').trim() || 'Thank you — we have your details.',
    String(formData.get('successBody') ?? '').trim() || null,
    redirectUrl,
    formData.get('active') === 'on',
  ];

  let formId = id;
  try {
    if (id) {
      const owned = (await pool.query(
        `SELECT 1 FROM public_forms WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rowCount;
      if (!owned) redirect('/admin/forms?error=' + encodeURIComponent('That form does not exist here.'));
      await pool.query(
        `UPDATE public_forms SET slug=$2, name=$3, headline=$4, intro=$5, submit_label=$6,
                fields=$7::jsonb, channel_group_id=$8, campaign=$9, stage_id=$10, assignee_id=$11,
                taxonomy_level_ordinal=$12, consent_text=$13, success_headline=$14,
                success_body=$15, redirect_url=$16, active=$17
          WHERE id=$1 AND organization_id=$18`,
        [id, ...values.slice(1), p.organizationId]);
    } else {
      const journey = (await pool.query(
        `SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [p.organizationId])).rows[0];
      formId = (await pool.query(
        `INSERT INTO public_forms (organization_id, slug, name, headline, intro, submit_label,
                                   fields, channel_group_id, campaign, stage_id, assignee_id,
                                   taxonomy_level_ordinal, consent_text, success_headline,
                                   success_body, redirect_url, active, journey_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING id`, [...values, journey?.id ?? null])).rows[0].id;
    }
  } catch (e) {
    // The slug is globally unique, because /f/<slug> carries no tenant. A collision is
    // a message, not a 500.
    if (String(e).includes('public_forms_slug_idx')) {
      back(id || 'new', `The address /f/${wantSlug} is already taken. Choose another.`);
    }
    throw e;
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Form',$2,$3,$4,$5::jsonb,$6)`,
    [p.organizationId, id ? 'Updated' : 'Created', formId, p.membershipId,
      JSON.stringify([{ field: 'slug', to: wantSlug }, { field: 'fields', to: `${fields.length} fields` }]),
      formData.get('active') === 'on' ? 'live' : 'not accepting submissions']);

  revalidatePath('/admin/forms');
  back(formId, id ? 'Saved.' : `Created. The page is live at /f/${wantSlug}.`, 'ok');
}

export async function toggleForm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const row = (await pool.query(
    `UPDATE public_forms SET active = NOT active
      WHERE id=$1 AND organization_id=$2 RETURNING slug, active`,
    [id, p.organizationId])).rows[0];
  if (!row) redirect('/admin/forms?error=' + encodeURIComponent('That form does not exist here.'));
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Form','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'active', to: row.active }]),
      row.active ? 'form reopened' : 'form closed to submissions']);
  revalidatePath('/admin/forms');
  redirect('/admin/forms?ok=' + encodeURIComponent(
    row.active ? `/f/${row.slug} is accepting submissions.` : `/f/${row.slug} is closed.`));
}

/**
 * A form is never deleted while it has submissions.
 *
 * Those rows are the evidence for where leads came from; removing them to tidy up a
 * list would quietly rewrite every attribution report that touches them. Closing a
 * form does everything deleting it would, without the damage.
 */
export async function deleteForm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const used = Number((await pool.query(
    `SELECT count(*)::int AS n FROM form_submissions WHERE form_id=$1`, [id])).rows[0].n);
  if (used > 0) {
    redirect('/admin/forms?error=' + encodeURIComponent(
      `This form has ${used} submission(s) on record, so it cannot be deleted — close it instead and the history stays intact.`));
  }
  const row = (await pool.query(
    `DELETE FROM public_forms WHERE id=$1 AND organization_id=$2 RETURNING slug`,
    [id, p.organizationId])).rows[0];
  if (row) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Form','Deleted',$2,$3,$4::jsonb,'form had no submissions')`,
      [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'slug', from: row.slug, to: null }])]);
  }
  revalidatePath('/admin/forms');
  redirect('/admin/forms');
}
