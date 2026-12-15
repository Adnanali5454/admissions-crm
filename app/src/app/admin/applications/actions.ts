'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { formatProblem, renderReference } from '@/lib/applications/reference';

const BASE = '/admin/applications';
function bad(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}error=${encodeURIComponent(msg)}`);
}
function done(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}ok=${encodeURIComponent(msg)}`);
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/* ─────────────────────────── the form itself ─────────────────────────── */

export async function saveApplicationForm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim() || null;
  const intro = String(formData.get('intro') ?? '').trim() || null;
  const successMessage = String(formData.get('successMessage') ?? '').trim() || null;
  const showOnPortal = formData.get('showOnPortal') === 'on';
  const active = formData.get('active') === 'on';
  const nodes = formData.getAll('node').map(String).filter(isUuid);
  if (!name) bad('Give the form a name.', 'forms');

  const slug = slugify(String(formData.get('slug') ?? '') || name);
  if (!slug) bad('That name produces no usable web address. Give the form a slug.', 'forms');

  /* Pages. The builder posts `p{n}title` and a repeated `p{n}field` per page, so a
     page with no fields simply disappears rather than becoming an empty step the
     applicant has to click through. */
  const pages: { title: string; fields: { fieldId: string; required: boolean }[] }[] = [];
  for (let n = 0; n < 6; n++) {
    const title = String(formData.get(`p${n}title`) ?? '').trim();
    const chosen = formData.getAll(`p${n}field`).map(String).filter(isUuid);
    if (!chosen.length) continue;
    const required = new Set(formData.getAll(`p${n}required`).map(String));
    pages.push({ title: title || `Step ${pages.length + 1}`, fields: chosen.map((fieldId) => ({ fieldId, required: required.has(fieldId) })) });
  }

  // A form that collects nothing is a page with a button on it. The original had
  // no such check and the teardown found forms that were live and empty.
  if (!pages.length) bad('An application form needs at least one field on one page.', 'forms');

  const all = pages.flatMap((pg) => pg.fields.map((f) => f.fieldId));
  if (new Set(all).size !== all.length) {
    bad('A field appears on more than one page. An applicant answering the same question twice is a bug, not a form.', 'forms');
  }
  const known = (await pool.query(
    `SELECT id FROM fields WHERE organization_id=$1 AND id = ANY($2::uuid[]) AND active`,
    [p.organizationId, all])).rows.map((r) => r.id as string);
  const unknown = all.filter((f) => !known.includes(f));
  if (unknown.length) bad('That form names a field this organization does not have.', 'forms');

  const clash = (await pool.query(
    `SELECT id FROM application_forms WHERE slug=$1 AND id <> $2::uuid`,
    [slug, isUuid(id) ? id : '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) bad(`The web address "${slug}" is already taken.`, 'forms');

  if (isUuid(id)) {
    await pool.query(
      `UPDATE application_forms
          SET name=$3, slug=$4, description=$5, intro=$6, success_message=$7,
              pages=$8::jsonb, applies_to_node_ids=$9::jsonb,
              show_on_portal=$10, active=$11, updated_at=now()
        WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, name, slug, description, intro, successMessage,
       JSON.stringify(pages), JSON.stringify(nodes), showOnPortal, active]);
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Application Form','Updated',$2,$3,$4::jsonb)`,
      [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', to: name }])]);
    revalidatePath(BASE);
    redirect(`${BASE}?tab=forms&edit=${id}&ok=${encodeURIComponent(`"${name}" saved.`)}`);
  }

  const row = (await pool.query(
    `INSERT INTO application_forms
       (organization_id, slug, name, description, intro, success_message, pages,
        applies_to_node_ids, show_on_portal, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10) RETURNING id`,
    [p.organizationId, slug, name, description, intro, successMessage,
     JSON.stringify(pages), JSON.stringify(nodes), showOnPortal, active])).rows[0];
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Application Form','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', to: name }])]);
  revalidatePath(BASE);
  redirect(`${BASE}?tab=forms&edit=${row.id}&ok=${encodeURIComponent(`"${name}" created. Publish it when it is ready.`)}`);
}

/**
 * Publish, or take back down.
 *
 * `Latest Changes Are Live` was one of the better patterns in the product we
 * replaced: it distinguishes published from published-but-edited-since. Here that
 * is just `published_at` compared against `updated_at`, which means it cannot
 * drift out of step with reality the way a stored status would.
 */
export async function publishApplicationForm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const down = formData.get('down') === '1';
  if (!isUuid(id)) bad('Unknown form.', 'forms');
  const r = (await pool.query(
    `UPDATE application_forms SET published_at=${down ? 'NULL' : 'now()'}, updated_at=now()
      WHERE id=$1 AND organization_id=$2 RETURNING name`, [id, p.organizationId])).rows[0];
  if (!r) bad('That form is not in this organization.', 'forms');
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Application Form','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'published', to: !down }])]);
  revalidatePath(BASE);
  done(down ? `"${r.name}" is no longer published.` : `"${r.name}" is live.`, 'forms');
}

/* ─────────────────────── the admissions cycle ────────────────────────── */

export async function saveCycle(formData: FormData) {
  const p = await requirePermission('config.manage');
  const nodeId = String(formData.get('nodeId') ?? '');
  if (!isUuid(nodeId)) bad('Unknown course.', 'cycle');
  const opens = String(formData.get('opensAt') ?? '').trim() || null;
  const expires = String(formData.get('expiresAt') ?? '').trim() || null;
  const seatsRaw = String(formData.get('seats') ?? '').trim();
  const seats = seatsRaw ? Number(seatsRaw) : null;
  if (seats != null && (!Number.isFinite(seats) || seats < 0)) bad('Seats is a whole number.', 'cycle');
  // A window that closes before it opens accepts nothing and explains nothing.
  if (opens && expires && new Date(expires) <= new Date(opens)) {
    bad('Applications would close before they opened.', 'cycle');
  }

  await pool.query(
    `INSERT INTO application_cycles (organization_id, taxonomy_node_id, opens_at, expires_at, seats, notes)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (organization_id, taxonomy_node_id)
     DO UPDATE SET opens_at=EXCLUDED.opens_at, expires_at=EXCLUDED.expires_at,
                   seats=EXCLUDED.seats, notes=EXCLUDED.notes, updated_at=now()`,
    [p.organizationId, nodeId, opens, expires, seats,
     String(formData.get('notes') ?? '').trim() || null]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Application Cycle','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, nodeId, p.membershipId,
     JSON.stringify([{ field: 'expires_at', to: expires }, { field: 'seats', to: seats }])]);
  revalidatePath(BASE);
  done('Admissions cycle saved.', 'cycle');
}

/* ───────────────────────── fees, per course ──────────────────────────── */

export async function saveFeeSchedule(formData: FormData) {
  const p = await requirePermission('config.manage');
  const nodeId = String(formData.get('nodeId') ?? '');
  const component = String(formData.get('component') ?? '');
  const amountRaw = String(formData.get('amount') ?? '').trim();
  if (!isUuid(nodeId)) bad('Unknown course.', 'fees');
  if (!['application', 'registration', 'course', 'installment', 'custom'].includes(component)) {
    bad('Unknown fee type.', 'fees');
  }
  const amount = Number(amountRaw);
  if (!amountRaw || !Number.isFinite(amount) || amount < 0) bad('A fee is a number, and not a negative one.', 'fees');

  const variesBy = formData.getAll('variesBy').map(String).filter(isUuid);

  /* Variants: up to six rows of "when this field is this value, charge this". */
  const variants: { match: Record<string, string>; amount: string }[] = [];
  for (let n = 0; n < 6; n++) {
    const field = String(formData.get(`v${n}field`) ?? '').trim();
    const value = String(formData.get(`v${n}value`) ?? '').trim();
    const amt = String(formData.get(`v${n}amount`) ?? '').trim();
    if (!field || !value || !amt) continue;
    if (!isUuid(field)) bad('A variant names a field that does not exist.', 'fees');
    if (!variesBy.includes(field)) {
      bad('A variant prices on a field that is not ticked as one the fee varies by. Tick it, or the variant will never apply.', 'fees');
    }
    const n2 = Number(amt);
    if (!Number.isFinite(n2) || n2 < 0) bad('A variant amount is a number, and not a negative one.', 'fees');
    variants.push({ match: { [field]: value }, amount: n2.toFixed(2) });
  }

  const existing = (await pool.query(
    `SELECT id FROM fee_schedules
      WHERE organization_id=$1 AND taxonomy_node_id=$2 AND component=$3::fee_component`,
    [p.organizationId, nodeId, component])).rows[0];

  if (existing) {
    await pool.query(
      `UPDATE fee_schedules SET amount=$2, varies_by_field_ids=$3::jsonb, variants=$4::jsonb, active=true
        WHERE id=$1`,
      [existing.id, amount.toFixed(2), JSON.stringify(variesBy), JSON.stringify(variants)]);
  } else {
    await pool.query(
      `INSERT INTO fee_schedules
         (organization_id, taxonomy_node_id, component, amount, varies_by_field_ids, variants)
       VALUES ($1,$2,$3::fee_component,$4,$5::jsonb,$6::jsonb)`,
      [p.organizationId, nodeId, component, amount.toFixed(2),
       JSON.stringify(variesBy), JSON.stringify(variants)]);
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Fee','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, nodeId, p.membershipId,
     JSON.stringify([{ field: component, to: amount }]),
     variants.length ? `${variants.length} special rates` : 'flat fee']);
  revalidatePath(BASE);
  done(`${component} fee saved.`, 'fees');
}

/* ───────────────── the application number format ─────────────────────── */

export async function saveNumberFormat(formData: FormData) {
  const p = await requirePermission('config.manage');
  const format = String(formData.get('format') ?? '').trim();
  const problem = formatProblem(format);
  if (problem) bad(problem, 'numbering');

  const before = (await pool.query(
    `SELECT application_number_format AS f, application_number_next AS n
       FROM organizations WHERE id=$1`, [p.organizationId])).rows[0];

  await pool.query(
    `UPDATE organizations SET application_number_format=$2, updated_at=now() WHERE id=$1`,
    [p.organizationId, format]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Organization','Updated',NULL,$2,$3::jsonb,$4)`,
    [p.organizationId, p.membershipId,
     JSON.stringify([{ field: 'application_number_format', from: before?.f, to: format }]),
     'references already issued keep the number they were given']);
  revalidatePath(BASE);
  done(`New applications will be numbered ${renderReference(format, Number(before?.n ?? 1))}. References already issued are unchanged.`, 'numbering');
}

/* ─────────────────── the scoped, audited re-open ─────────────────────── */

/**
 * Unlock named fields across a cohort of submitted applications.
 *
 * The narrow version of this is the whole point. "The board changed its mark-sheet
 * format and 300 applicants need to re-enter one field" is a real Tuesday, and the
 * alternatives are both bad: reopen everything, or edit 300 records by hand. So the
 * unlock names the fields, names the cohort, counts what it touched, and is written
 * down with the person who did it.
 */
export async function reopenApplications(formData: FormData) {
  const p = await requirePermission('application.manage');
  const fieldIds = formData.getAll('field').map(String).filter(isUuid);
  const status = String(formData.get('status') ?? '').trim();
  const nodeId = String(formData.get('nodeId') ?? '').trim();
  const reason = String(formData.get('reason') ?? '').trim();
  const templateId = String(formData.get('templateId') ?? '').trim();

  if (!fieldIds.length) bad('Name at least one field to unlock.', 'reopen');
  if (!reason) bad('Say why. An unlock with no reason is an unlock nobody can question later.', 'reopen');

  const known = (await pool.query(
    `SELECT id, label FROM fields WHERE organization_id=$1 AND id = ANY($2::uuid[])`,
    [p.organizationId, fieldIds])).rows;
  if (known.length !== fieldIds.length) bad('That unlock names a field this organization does not have.', 'reopen');

  const where: string[] = ['organization_id = $1', `status <> 'started'`];
  const params: unknown[] = [p.organizationId];
  if (status) { params.push(status); where.push(`status = $${params.length}`); }
  if (isUuid(nodeId)) { params.push(nodeId); where.push(`taxonomy_node_id = $${params.length}`); }

  params.push(JSON.stringify(fieldIds));
  const touched = (await pool.query(
    `UPDATE applications
        SET unlocked_fields = (
              SELECT coalesce(jsonb_agg(DISTINCT x), '[]'::jsonb)
                FROM jsonb_array_elements_text(unlocked_fields || $${params.length}::jsonb) AS x),
            updated_at = now()
      WHERE ${where.join(' AND ')}
      RETURNING id, lead_id`, params)).rows;

  const labels = known.map((k) => k.label as string).join(', ');
  const cohortLabel = [
    status ? `status ${status}` : 'every submitted application',
    isUuid(nodeId) ? 'on one course' : null,
  ].filter(Boolean).join(', ');

  /* The optional notification. Queued through the same governed path a counsellor's
     message takes, so an unlock across 300 applicants cannot become 300 messages
     that ignore the contact policy. */
  let notified = 0;
  if (isUuid(templateId) && touched.length) {
    const { sendMessage } = await import('@/lib/messaging/outbound');
    const tpl = (await pool.query(
      `SELECT id, channel, name FROM templates WHERE id=$1 AND organization_id=$2 AND active`,
      [templateId, p.organizationId])).rows[0];
    if (tpl) {
      for (const a of touched) {
        const r = await sendMessage({
          organizationId: p.organizationId, leadId: a.lead_id as string,
          channel: tpl.channel, templateId: tpl.id, actorId: p.membershipId,
          override: false, reason: `application re-opened: ${reason}`,
        });
        if (r.ok) notified++;
      }
    }
  }

  const run = (await pool.query(
    `INSERT INTO application_reopens
       (organization_id, field_ids, cohort, cohort_label, application_count,
        template_id, notified_count, reason, actor_id)
     VALUES ($1,$2::jsonb,$3::jsonb,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.organizationId, JSON.stringify(fieldIds),
     JSON.stringify({ status: status || null, taxonomyNodeId: isUuid(nodeId) ? nodeId : null }),
     cohortLabel, touched.length, isUuid(templateId) ? templateId : null, notified, reason, p.membershipId])).rows[0];

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Application','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, run.id, p.membershipId,
     JSON.stringify([{ field: 'unlocked_fields', to: labels, count: touched.length }]), reason]);

  revalidatePath(BASE);
  revalidatePath('/applications');
  done(
    `${labels} unlocked on ${touched.length} application${touched.length === 1 ? '' : 's'}` +
    (notified ? `, ${notified} applicants notified.` : '.'),
    'reopen');
}

/* ─────────────────────────── the portal ──────────────────────────────── */

export async function savePortalSettings(formData: FormData) {
  const p = await requirePermission('config.manage');
  const settings = {
    enabled: formData.get('portalEnabled') === 'on',
    displayName: String(formData.get('displayName') ?? '').trim(),
    showLogo: formData.get('showLogo') === 'on',
    heading: String(formData.get('heading') ?? '').trim(),
    intro: String(formData.get('portalIntro') ?? '').trim(),
    helpTitle: String(formData.get('helpTitle') ?? '').trim(),
    helpBody: String(formData.get('helpBody') ?? '').trim(),
    supportEmail: String(formData.get('supportEmail') ?? '').trim(),
    supportPhone: String(formData.get('supportPhone') ?? '').trim(),
    // The join between the portal and lead capture: the Register button points at
    // an enquiry form, so a self-registration is attributed through the same
    // channel/source/medium model as every other lead rather than arriving unattributed.
    registerFormSlug: String(formData.get('registerFormSlug') ?? '').trim(),
    showPayments: formData.get('showPayments') === 'on',
    showDocuments: formData.get('showDocuments') === 'on',
  };
  if (settings.enabled && !settings.displayName) {
    bad('Give the portal a name to show applicants, or turn it off.', 'portal');
  }
  await pool.query(
    `UPDATE organizations SET portal_settings=$2::jsonb, updated_at=now() WHERE id=$1`,
    [p.organizationId, JSON.stringify(settings)]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Organization','Updated',NULL,$2,$3::jsonb)`,
    [p.organizationId, p.membershipId, JSON.stringify([{ field: 'portal', to: settings.enabled ? 'on' : 'off' }])]);
  revalidatePath(BASE);
  revalidatePath('/portal');
  done(settings.enabled ? 'Portal settings saved. The portal is live.' : 'Portal settings saved. The portal is off.', 'portal');
}
