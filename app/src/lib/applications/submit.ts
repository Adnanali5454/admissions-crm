/**
 * Submitting an application.
 *
 * Different from an enquiry in three ways that matter, and the same in every way
 * that should be.
 *
 * Same: validation goes through the one registry validator, so a value the CRM
 * would reject cannot enter through a web page; the spam signals are the same
 * three cheap ones; and every attempt is recorded whatever the outcome.
 *
 * Different: an application belongs to a lead that usually already exists, so
 * this attaches rather than creating a duplicate. It issues a human-readable
 * reference, allocated by the database in the statement that reads it — two
 * applications submitted in the same second is not an edge case in an admissions
 * cycle. And it raises the fees the answers actually imply, which is the whole
 * point of a fee that varies by field: it is computed once, here, from the same
 * resolver the admin screen previews with.
 */
import { canonicalPhone } from '@/lib/phone';
import { clipName } from '@/lib/leads/contact-validation';
import { pool } from '@/db/client';
import { validateFieldValue, isFilled } from '@/lib/fields/validate';
import { renderReference } from './reference';
import { resolveFee, orderComponents, type FeeSchedule } from '@/lib/fees/resolve';
import type { ApplicationFormDefinition } from './definition';

export type ApplyOutcome =
  | { ok: true; applicationId: string; leadId: string; reference: string; fees: { component: string; amount: number; currency: string; reason: string }[] }
  | { ok: false; errors: string[] };

export interface ApplyContext {
  values: Record<string, string>;
  courseId: string | null;
  firstName: string; lastName: string; email: string; phone: string;
  consent: boolean;
  honeypot: string;
  elapsedMs: number | null;
  ip: string | null;
  userAgent: string | null;
}

export const MIN_FILL_MS = 3_000;
export const IP_HOURLY_LIMIT = 10;

export async function submitApplication(
  form: ApplicationFormDefinition, ctx: ApplyContext,
): Promise<ApplyOutcome> {
  if (!form.active || !form.published) {
    return { ok: false, errors: ['This application is not open at the moment.'] };
  }

  /* Spam, with the same three signals the enquiry forms use and no CAPTCHA. A bot
     told it failed simply tries again differently, so the honeypot and the clock
     answer as though they worked. */
  if (ctx.honeypot.trim() !== '') return { ok: true, applicationId: '', leadId: '', reference: '', fees: [] };
  if (ctx.elapsedMs !== null && ctx.elapsedMs >= 0 && ctx.elapsedMs < MIN_FILL_MS) {
    return { ok: true, applicationId: '', leadId: '', reference: '', fees: [] };
  }
  if (ctx.ip) {
    const recent = Number((await pool.query(
      `SELECT count(*)::int AS n FROM form_submissions
        WHERE ip=$1 AND created_at > now() - interval '1 hour'`, [ctx.ip])).rows[0].n);
    if (recent >= IP_HOURLY_LIMIT) {
      return { ok: false, errors: ['Too many submissions from this connection. Please try again later.'] };
    }
  }

  /* ── validation ────────────────────────────────────────────────── */
  const errors: string[] = [];
  if (!ctx.consent) errors.push('Please confirm the information you have given is accurate.');
  if (!ctx.firstName.trim()) errors.push('First name is required.');
  if (!ctx.email.trim() && !ctx.phone.trim()) {
    errors.push('Please give us either a phone number or an email address, so we can reach you about this application.');
  }

  const all = form.pages.flatMap((p) => p.fields);
  for (const f of all) {
    const raw = ctx.values[f.id] ?? '';
    if (f.required && !isFilled(raw)) { errors.push(`${f.label} is required.`); continue; }
    const problem = validateFieldValue(f, raw);
    if (problem) errors.push(problem);
  }

  const course = form.courses.find((c) => c.value === ctx.courseId) ?? null;
  if (form.courses.length) {
    if (!course) errors.push('Please choose which course you are applying for.');
    else if (course.closed) errors.push(`Applications for ${course.label} have closed.`);
  }
  if (errors.length) return { ok: false, errors };

  /* ── the lead this application belongs to ──────────────────────── */
  const phone = canonicalPhone(ctx.phone);
  const email = ctx.email.trim();
  const existing = (await pool.query(
    `SELECT id FROM leads
      WHERE organization_id=$1 AND deleted_at IS NULL
        AND ((($2 <> '') AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = right(regexp_replace($2, '\\D', '', 'g'), 10)) OR (($3 <> '') AND lower(email)=lower($3)))
      ORDER BY created_at LIMIT 1`,
    [form.organizationId, phone, email])).rows[0];

  let leadId: string;
  if (existing) {
    leadId = existing.id as string;
    // An applicant who has gone quiet and then applies is unmistakably contactable
    // again, so suppression is lifted the same way a re-enquiry lifts it.
    await pool.query(
      `UPDATE leads SET contact_suppressed_at=NULL, updated_at=now() WHERE id=$1`, [leadId]);
  } else {
    const stage = (await pool.query(
      `SELECT id FROM stages WHERE organization_id=$1 AND is_default=true LIMIT 1`,
      [form.organizationId])).rows[0]?.id ?? null;
    const journey = (await pool.query(
      `SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`,
      [form.organizationId])).rows[0]?.id ?? null;
    leadId = ((await pool.query(
      `INSERT INTO leads (organization_id, reference, journey_id, stage_id, first_name, last_name, email, phone)
       VALUES ($1, 'L-' || to_char(now(),'YYMMDD') || '-' || to_hex(nextval('lead_ref_seq')), $2,$3,$4,$5,$6,$7)
       RETURNING id`,
      [form.organizationId, journey, stage, clipName(ctx.firstName.trim() || null),
       clipName(ctx.lastName.trim() || null), email || null, phone || null])).rows[0].id) as string;
  }

  if (ctx.courseId) {
    await pool.query(
      `INSERT INTO lead_preferences (organization_id, lead_id, rank, taxonomy_node_id)
       SELECT $1,$2, coalesce((SELECT max(rank) FROM lead_preferences WHERE lead_id=$2),0)+1, $3
        WHERE NOT EXISTS (SELECT 1 FROM lead_preferences WHERE lead_id=$2 AND taxonomy_node_id=$3)`,
      [form.organizationId, leadId, ctx.courseId]);
  }

  /* ── the reference ─────────────────────────────────────────────────
     Allocated and read in one statement. Reading a counter and writing it back
     issues the same number twice the first time two people submit together, and
     an admissions cycle is exactly when that happens.                          */
  const alloc = (await pool.query(
    `UPDATE organizations
        SET application_number_next = application_number_next + 1
      WHERE id = $1
      RETURNING application_number_next - 1 AS counter, application_number_format AS fmt`,
    [form.organizationId])).rows[0];
  const reference = renderReference(String(alloc.fmt), Number(alloc.counter));

  const app = (await pool.query(
    `INSERT INTO applications
       (organization_id, lead_id, reference, form_name, form_id, taxonomy_node_id,
        status, submitted_at, data, current_step_title)
     VALUES ($1,$2,$3,$4,$5,$6,'submitted',now(),$7::jsonb,'Submitted')
     RETURNING id`,
    [form.organizationId, leadId, reference, form.name, form.id, ctx.courseId,
     JSON.stringify(Object.fromEntries(all.map((f) => [f.id, ctx.values[f.id] ?? ''])))])).rows[0];

  /* ── what it costs ─────────────────────────────────────────────────
     Computed here from the applicant's own answers, not looked up as a flat
     price. A fee that varies by field is only worth modelling if something
     actually reads the variants.                                              */
  const schedules = (await pool.query(
    `SELECT id, component::text AS component, amount, currency,
            varies_by_field_ids AS "variesByFieldIds", variants, active
       FROM fee_schedules
      WHERE organization_id=$1 AND active AND taxonomy_node_id = $2::uuid
        AND component IN ('application','registration')`,
    [form.organizationId, ctx.courseId])).rows as FeeSchedule[];

  const fees: { component: string; amount: number; currency: string; reason: string }[] = [];
  for (const s of orderComponents(schedules)) {
    const r = resolveFee(s, ctx.values);
    // An undecided fee is not raised. Invoicing somebody a price the form has not
    // established is worse than invoicing them later.
    if (r.incomplete || !(r.amount > 0)) continue;
    await pool.query(
      `INSERT INTO payments (organization_id, lead_id, application_id, component, amount, currency, status, due_at)
       VALUES ($1,$2,$3,$4::fee_component,$5,$6,'pending', now() + interval '7 days')`,
      [form.organizationId, leadId, app.id, r.component, r.amount.toFixed(2), r.currency]);
    fees.push({ component: r.component, amount: r.amount, currency: r.currency, reason: r.reason });
  }

  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: form.organizationId, leadId, type: 'application_status_changed',
    actorKind: 'system',
    body: `Applied through "${form.name}"${course ? ` for ${course.label}` : ''} — ${reference}.`,
  });

  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: 'lead_updated', organizationId: form.organizationId, leadId });

  return { ok: true, applicationId: app.id as string, leadId, reference, fees };
}
