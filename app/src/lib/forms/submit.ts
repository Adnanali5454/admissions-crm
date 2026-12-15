import { canonicalPhone } from '@/lib/phone';
import { pool } from '@/db/client';
import { clipName } from '@/lib/leads/contact-validation';
import { validateFieldValue, normaliseFieldValue, isFilled } from '@/lib/fields/validate';
import type { PublicFormDefinition } from './definition';

/**
 * What happens when a stranger presses Submit.
 *
 * Four rules, in this order, and the order matters:
 *
 *  1. Every submission is recorded — accepted, rejected or spam. A form that silently
 *     drops what it does not like is indistinguishable from a form that is broken, and
 *     the person who filled it in is gone either way. "The website form stopped
 *     working" has to be a question with an answer.
 *  2. Attribution comes from the form, never from the page. A page that could name its
 *     own source would let anyone with the URL forge the numbers every marketing
 *     decision is made on.
 *  3. A returning enquirer is a re-enquiry, not a second record. Duplicate leads are
 *     how two counsellors end up calling the same person about the same course.
 *  4. Validation is the shared registry validator, so a value the CRM would reject
 *     cannot enter through a web page.
 */

export type SubmitOutcome =
  | { ok: true; kind: 'created' | 'reenquiry'; leadId: string }
  | { ok: false; kind: 'rejected' | 'spam' | 'closed'; errors: string[] };

export interface SubmitContext {
  values: Record<string, string>;
  consent: boolean;
  /** The hidden field a human never fills in and a naive bot always does. */
  honeypot: string;
  /** Milliseconds between the page rendering and the submission arriving. */
  elapsedMs: number | null;
  courseId: string | null;
  ip: string | null;
  userAgent: string | null;
}

/** Submissions allowed from one address in one hour. Generous for a family; not for a script. */
export const IP_HOURLY_LIMIT = 20;
/** A form filled in faster than this was not filled in by a person. */
export const MIN_FILL_MS = 2_000;

export async function submitForm(
  form: PublicFormDefinition, ctx: SubmitContext,
): Promise<SubmitOutcome> {
  const record = async (
    outcome: string, reason: string | null, leadId: string | null,
  ) => {
    await pool.query(
      `INSERT INTO form_submissions (organization_id, form_id, lead_id, outcome, reason, payload, ip, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
      [form.organizationId, form.id, leadId, outcome, reason,
        JSON.stringify(redact(form, ctx.values)), ctx.ip, ctx.userAgent?.slice(0, 300) ?? null]);
  };

  if (!form.active) {
    await record('rejected', 'form is not active', null);
    return { ok: false, kind: 'closed', errors: ['This form is no longer accepting submissions.'] };
  }

  /* ── spam, without making a real person prove they are one ──────────
     No CAPTCHA. Three cheap signals catch the scripted traffic that actually turns
     up, and none of them cost a human anything: a field they never see, a clock
     that says the page was not even read, and a ceiling per address.            */
  if (ctx.honeypot.trim() !== '') {
    await record('spam', 'honeypot filled', null);
    // Answered as if it worked. A bot told it failed simply tries again differently.
    return { ok: true, kind: 'created', leadId: '' };
  }
  if (ctx.elapsedMs !== null && ctx.elapsedMs >= 0 && ctx.elapsedMs < MIN_FILL_MS) {
    await record('spam', `submitted in ${ctx.elapsedMs}ms`, null);
    return { ok: true, kind: 'created', leadId: '' };
  }
  if (ctx.ip) {
    const recent = Number((await pool.query(
      `SELECT count(*)::int AS n FROM form_submissions
        WHERE ip = $1 AND created_at > now() - interval '1 hour'`, [ctx.ip])).rows[0].n);
    if (recent >= IP_HOURLY_LIMIT) {
      await record('spam', `rate limit: ${recent} submissions from this address in an hour`, null);
      return { ok: false, kind: 'spam', errors: ['Too many submissions from this connection. Please try again later.'] };
    }
  }

  /* ── validation ────────────────────────────────────────────────── */
  const errors: string[] = [];
  if (!ctx.consent) errors.push('Please confirm you are happy to be contacted.');

  for (const f of form.fields) {
    const raw = ctx.values[f.id] ?? '';
    if (f.required && !isFilled(raw)) { errors.push(`${f.label} is required.`); continue; }
    const problem = validateFieldValue(f, raw);
    if (problem) errors.push(problem);
  }

  // A lead nobody can contact is not a lead. Whatever else the form asks for, it has
  // to come away with a phone number or an email address.
  const phone = canonicalPhone(String(ctx.values.phone ?? ''));
  const email = String(ctx.values.email ?? '').trim();
  if (!phone && !email) errors.push('Please give us either a phone number or an email address.');

  if (form.courses.length && ctx.courseId && !form.courses.some((c) => c.value === ctx.courseId)) {
    errors.push('That course is not one of the options.');
  }

  if (errors.length) {
    await record('rejected', errors.slice(0, 3).join(' '), null);
    return { ok: false, kind: 'rejected', errors };
  }

  /* ── attribution, from the form ─────────────────────────────────── */
  const group = form.channelGroupId
    ? (await pool.query(
        `SELECT id, channel_id, source_id FROM channel_groups
          WHERE id = $1 AND organization_id = $2 AND active = true`,
        [form.channelGroupId, form.organizationId])).rows[0]
    : null;

  /* ── a returning enquirer is a re-enquiry, not a duplicate ──────── */
  const existing = (await pool.query(
    `SELECT id FROM leads
      WHERE organization_id = $1 AND deleted_at IS NULL
        AND ((($2 <> '') AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = right(regexp_replace($2, '\\D', '', 'g'), 10)) OR (($3 <> '') AND lower(email) = lower($3)))
      ORDER BY created_at LIMIT 1`,
    [form.organizationId, phone, email])).rows[0];

  const { recordActivity } = await import('@/lib/activity/record');
  const { dispatch } = await import('@/lib/automation/ports');

  if (existing) {
    const rank = Number((await pool.query(
      `SELECT coalesce(max(rank), 0) + 1 AS n FROM lead_sources WHERE lead_id = $1`,
      [existing.id])).rows[0].n);
    await pool.query(
      `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, campaign, taxonomy_node_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [form.organizationId, existing.id, rank, group?.channel_id ?? null, group?.source_id ?? null,
        form.campaign, ctx.courseId]);
    // A second enquiry is a signal, not noise: the flag is what the re-enquiry
    // automations and the "returning interest" reports are built on.
    await pool.query(
      `UPDATE leads SET is_reenquiry = true, contact_suppressed_at = NULL, updated_at = now()
        WHERE id = $1`, [existing.id]);
    await pool.query(`UPDATE lead_scores SET frozen = false WHERE lead_id = $1`, [existing.id]);
    await applyValues(form, ctx, existing.id, { overwrite: false });
    await recordActivity({
      organizationId: form.organizationId, leadId: existing.id, type: 'reenquiry',
      actorKind: 'system', body: `Enquired again through "${form.name}".`,
      scoringKey: 'lead_reenquiry',
    });
    await record('reenquiry', `matched on ${phone ? 'phone' : 'email'}`, existing.id);
    await dispatch({ trigger: 'reenquiry', organizationId: form.organizationId, leadId: existing.id });
    return { ok: true, kind: 'reenquiry', leadId: existing.id };
  }

  const journey = form.journeyId ?? (await pool.query(
    `SELECT id FROM journeys WHERE organization_id = $1 AND key = 'lead'`,
    [form.organizationId])).rows[0]?.id;
  const stage = form.stageId ?? (await pool.query(
    `SELECT id FROM stages WHERE organization_id = $1 AND is_default = true LIMIT 1`,
    [form.organizationId])).rows[0]?.id ?? null;

  const lead = (await pool.query(
    `INSERT INTO leads (organization_id, reference, journey_id, stage_id,
                        first_name, last_name, email, phone,
                        primary_channel_id, primary_source_id, primary_campaign, assignee_id)
     VALUES ($1, 'L-' || to_char(now(),'YYMMDD') || '-' || to_hex(nextval('lead_ref_seq')),
             $2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING id`,
    [form.organizationId, journey, stage,
      clipName(String(ctx.values.first_name ?? '').trim() || null),
      clipName(String(ctx.values.last_name ?? '').trim() || null),
      email || null, phone || null,
      group?.channel_id ?? null, group?.source_id ?? null, form.campaign,
      form.assigneeId])).rows[0];

  await pool.query(
    `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, campaign, taxonomy_node_id)
     VALUES ($1,$2,1,$3,$4,$5,$6)`,
    [form.organizationId, lead.id, group?.channel_id ?? null, group?.source_id ?? null,
      form.campaign, ctx.courseId]);
  if (ctx.courseId) {
    await pool.query(
      `INSERT INTO lead_preferences (organization_id, lead_id, rank, taxonomy_node_id) VALUES ($1,$2,1,$3)`,
      [form.organizationId, lead.id, ctx.courseId]);
  }

  await applyValues(form, ctx, lead.id, { overwrite: true });
  await recordActivity({
    organizationId: form.organizationId, leadId: lead.id, type: 'lead_created',
    actorKind: 'system', body: `Submitted "${form.name}".`,
  });
  await pool.query(`UPDATE leads SET creation_source='live_form', owner_since=now() WHERE id=$1`, [lead.id]);
  if (form.assigneeId) {
    await pool.query(
      `INSERT INTO ownership_spans (organization_id, lead_id, owner_id, reason, assigned_by_kind)
       VALUES ($1,$2,$3,'new_lead_allocation','system')`, [form.organizationId, lead.id, form.assigneeId]);
  }
  // The checkbox they ticked is the evidence: store it with the wording version they saw.
  const { recordConsent } = await import('@/lib/consent/ledger');
  await recordConsent({
    organizationId: form.organizationId, leadId: lead.id,
    purposes: ['calling', 'whatsapp', 'sms', 'email_marketing'], channel: 'web_form',
    evidenceRef: `form:${form.id ?? form.name}`,
  });
  await record('created', null, lead.id);
  await dispatch({ trigger: 'lead_created', organizationId: form.organizationId, leadId: lead.id });

  return { ok: true, kind: 'created', leadId: lead.id };
}

/**
 * Write the submitted values onto the lead.
 *
 * On a re-enquiry nothing already on the record is overwritten. Someone re-submitting
 * a short form should not be able to blank a field a counsellor filled in during a
 * long phone call — the new answer is added where there was nothing, and the existing
 * one is left alone.
 */
async function applyValues(
  form: PublicFormDefinition, ctx: SubmitContext, leadId: string, opts: { overwrite: boolean },
) {
  const lead = (await pool.query(
    `SELECT data, last_name, email, phone, alternate_phone FROM leads WHERE id = $1`, [leadId])).rows[0];
  const data = (lead?.data ?? {}) as Record<string, unknown>;

  const core: Record<string, unknown> = {};
  for (const f of form.fields) {
    const raw = ctx.values[f.id] ?? '';
    if (!isFilled(raw)) continue;

    if (f.core) {
      // city writes to city_id, which a public form has no id for; the value is kept
      // in the submission record instead of guessed at.
      if (f.core === 'city_id') continue;
      const current = lead?.[f.core];
      if (opts.overwrite || !isFilled(current)) {
        const v = String(raw).trim();
        core[f.core] = f.core === 'first_name' || f.core === 'last_name' ? clipName(v) : v;
      }
      continue;
    }
    if (opts.overwrite || !isFilled(data[f.id])) {
      data[f.id] = normaliseFieldValue(f, raw);
    }
  }

  const sets = ['data = $2::jsonb', 'updated_at = now()'];
  const params: unknown[] = [leadId, JSON.stringify(data)];
  for (const [col, val] of Object.entries(core)) {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  }
  await pool.query(`UPDATE leads SET ${sets.join(', ')} WHERE id = $1`, params);
}

/**
 * What gets kept in the submission record.
 *
 * The payload exists to answer "what did this person actually send us", so it keeps
 * the values — but a field the registry marks as sensitive is stored as a marker
 * rather than a value. The submissions table is read by anyone who can see the form's
 * configuration, which is a wider audience than the lead record itself.
 */
function redact(form: PublicFormDefinition, values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of form.fields) {
    const raw = values[f.id];
    if (!isFilled(raw)) continue;
    // Anything the registry marks sensitive or financial is recorded as present, not
    // as a value. It is already on the lead, where the record-level permissions apply;
    // copying it here would make it readable to everyone who can see a form's history.
    out[f.key ?? f.id] = f.piiClass === 'sensitive' || f.piiClass === 'financial'
      ? '[withheld]'
      : raw;
  }
  return out;
}
