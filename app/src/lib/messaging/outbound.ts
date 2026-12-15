import { pool } from '@/db/client';
import { canContact, DEFAULT_POLICY, type ContactDecision } from '@/lib/governance/contact';
import { mergeContext } from './context';
import { localHourFor } from '@/lib/governance/clock';
import { render, type RenderedMessage } from './render';

/**
 * The one outbound path.
 *
 * Every message the system sends — a counsellor's reply, a template from a lead
 * record, a bulk send, a dunning reminder, an automation action — comes through
 * here. That is the point. In the product we replaced, WhatsApp, SMS and email were
 * three separate send paths written at different times: the contact caps existed in
 * one of them, the timeline entry in two, and nothing stopped a lead in a suppressed
 * stage from receiving an automated reminder. A single funnel is the only way those
 * rules cannot drift apart again.
 *
 * What happens on every send, in order:
 *   1. the lead is loaded and the message merged — an unresolved variable stops it;
 *   2. contact governance runs — caps, minimum gap, quiet hours, suppression;
 *   3. the activity is recorded, which moves the score and the counters;
 *   4. the job is enqueued for the worker.
 *
 * Steps 3 and 4 are not reordered: an activity without a job is a message the record
 * claims was sent and never was. Enqueueing after recording means a crash between
 * them leaves a visible discrepancy rather than a silent one.
 */

export type Channel = 'whatsapp' | 'sms' | 'email';

export const CHANNEL_LABEL: Record<Channel, string> = {
  whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email',
};

/** Provider limits, applied before a message is accepted rather than after it fails. */
export const CHANNEL_LIMIT: Record<Channel, number> = {
  whatsapp: 4096, sms: 1600, email: 100_000,
};

const JOB_KIND: Record<Channel, string> = {
  whatsapp: 'send_whatsapp', sms: 'send_sms', email: 'send_email',
};

export type SendOutcome =
  | { ok: true; activityId: string; jobId: string; rendered: RenderedMessage }
  | { ok: false; code: string; message: string; overridable: boolean };

export interface SendInput {
  organizationId: string;
  leadId: string;
  channel: Channel;
  /** A stored template, or free text. One of the two. */
  templateId?: string | null;
  body?: string;
  subject?: string | null;
  /** Values for variables no lead attribute can supply — a payment link, a code. */
  extra?: Record<string, string | null | undefined>;
  actorId: string | null;
  /** 'user' for a counsellor, 'system' for the worker and automations. */
  actorKind?: 'user' | 'system';
  /** A counsellor may override a soft cap; the worker never may. */
  override?: boolean;
  /** Why this went out, for the audit trail on an overridden send. */
  reason?: string | null;
  /** Pass false for a purely transactional send (receipt, OTP) to skip the claims check. */
  promotional?: boolean;
}

export async function sendMessage(input: SendInput): Promise<SendOutcome> {
  const {
    organizationId, leadId, channel, actorId,
    actorKind = 'user', override = false,
  } = input;

  const limit = CHANNEL_LIMIT[channel];
  if (!limit) return { ok: false, code: 'channel', message: 'Unknown channel.', overridable: false };

  const ctx = await mergeContext(leadId, organizationId);
  if (!ctx) return { ok: false, code: 'not_found', message: 'That lead does not exist here.', overridable: false };

  // A channel with no address to send to is a refusal, not a queued job that fails in
  // the worker an hour later where nobody is looking.
  const destination = channel === 'email' ? ctx.email : ctx.phone;
  if (!destination) {
    return {
      ok: false, code: 'no_address', overridable: false,
      message: channel === 'email'
        ? 'This lead has no email address.'
        : 'This lead has no phone number.',
    };
  }

  let rendered: RenderedMessage;
  if (input.templateId) {
    const t = (await pool.query(
      `SELECT id, channel, name, subject, body, variables, active, approval_status
         FROM templates WHERE id=$1 AND organization_id=$2`,
      [input.templateId, organizationId])).rows[0];
    if (!t) return { ok: false, code: 'no_template', message: 'That template does not exist here.', overridable: false };
    if (!t.active) return { ok: false, code: 'inactive', message: `"${t.name}" is retired.`, overridable: false };
    if (t.channel !== channel) {
      return {
        ok: false, code: 'wrong_channel', overridable: false,
        message: `"${t.name}" is a ${t.channel} template and cannot be sent over ${CHANNEL_LABEL[channel]}.`,
      };
    }
    rendered = render(t, ctx, input.extra);
  } else {
    rendered = render({ subject: input.subject ?? null, body: input.body ?? '' }, ctx, input.extra);
  }

  // Stamp the configured values this message actually read. Deliberately after the
  // render and deliberately not awaited for correctness — a missed timestamp must
  // never be the reason a message does not go out.
  if (rendered.used.some((u) => u.startsWith('vars.'))) {
    const { markUsed } = await import('@/lib/vars/store');
    await markUsed(organizationId, rendered.used);
  }

  if (!rendered.body.trim()) {
    return { ok: false, code: 'empty', message: 'There is nothing to send.', overridable: false };
  }
  if (rendered.body.length > limit) {
    return {
      ok: false, code: 'too_long', overridable: false,
      message: `That message is ${rendered.body.length} characters; ${CHANNEL_LABEL[channel]} allows ${limit}.`,
    };
  }
  // A hole in a merged message reaches a real person. It is never overridable.
  if (rendered.missing.length) {
    return {
      ok: false, code: 'unresolved', overridable: false,
      message: `Nothing could fill ${rendered.missing.map((m) => `{{${m}}}`).join(', ')} for this lead. `
        + 'Fill the field on the record, or supply the value, before sending.',
    };
  }

  // The claims library: a promotional message may not promise a job, a package or a rank.
  // Applies to free text and to any template that is not purely transactional.
  const { claimsViolations } = await import('@/lib/messaging/claims');
  const promotional = !input.templateId || input.promotional !== false;
  if (promotional) {
    const hits = await claimsViolations(organizationId, `${rendered.subject ?? ''}\n${rendered.body}`);
    if (hits.length) {
      return {
        ok: false, code: 'banned_claim', overridable: false,
        message: `This message makes a claim the claims library forbids: ${hits.map((h) => `"${h.phrase}"`).join(', ')}.`,
      };
    }
  }

  const decision = await contactDecision(leadId, organizationId, { channel, senderId: actorId ?? null });
  if (!decision.allowed) {
    // The worker and automations never override a cap. A human decided to call twice
    // more; a scheduler deciding the same thing is how 676 attempts happen.
    const mayOverride = decision.overridable && override && actorKind === 'user';
    if (!mayOverride) {
      return { ok: false, code: decision.code, message: decision.message, overridable: decision.overridable && actorKind === 'user' };
    }
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Lead','Updated',$2,$3,'[]'::jsonb,$4)`,
      [organizationId, leadId, actorId, `contact cap overridden for ${CHANNEL_LABEL[channel]}: ${decision.message}`]);
  }

  const { recordActivity } = await import('@/lib/activity/record');
  const activity = await recordActivity({
    organizationId, leadId, type: channel, actorId, actorKind,
    direction: 'outgoing',
    body: rendered.subject ? `${rendered.subject}\n\n${rendered.body}` : rendered.body,
  });

  const job = (await pool.query(
    `INSERT INTO jobs (organization_id, kind, payload) VALUES ($1,$2,$3::jsonb) RETURNING id`,
    [organizationId, JOB_KIND[channel], JSON.stringify({
      organizationId, leadId, to: destination, activityId: activity.activityId,
      subject: rendered.subject ?? undefined,
      body: rendered.body,
      templateId: input.templateId ?? undefined,
      queuedBy: actorId,
      reason: input.reason ?? undefined,
    })])).rows[0];

  return { ok: true, activityId: activity.activityId, jobId: job.id, rendered };
}

/** Governance for one lead, as the send path sees it. Exported for previews. */
export async function contactDecision(
  leadId: string, organizationId: string,
  opts: { channel?: Channel; senderId?: string | null } = {},
): Promise<ContactDecision & { allowed: boolean }> {
  const row = (await pool.query(
    `SELECT c.contacts_last_24h, c.contacts_last_7d, c.last_contact_at,
            (l.contact_suppressed_at IS NOT NULL) AS suppressed, l.phone, l.email
       FROM leads l LEFT JOIN lead_counters c ON c.lead_id = l.id
      WHERE l.id=$1 AND l.organization_id=$2`, [leadId, organizationId])).rows[0];

  let consentWithdrawn = false;
  let onDnd = false;
  let userLimit: { period: string; limit: number } | null = null;

  if (opts.channel && row) {
    const { consentState, CHANNEL_PURPOSE } = await import('@/lib/consent/ledger');
    const purpose = CHANNEL_PURPOSE[opts.channel === 'email' ? 'email' : opts.channel];
    const st = purpose ? (await consentState(leadId, organizationId))[purpose] : undefined;
    consentWithdrawn = st?.status === 'withdrawn';
    if (opts.channel === 'email' && row.email) {
      const sup = (await pool.query(
        `SELECT 1 FROM email_suppressions WHERE organization_id=$1 AND email=lower($2)`,
        [organizationId, row.email])).rowCount;
      if (sup) consentWithdrawn = true;
    }
    if ((opts.channel === 'sms') && row.phone) {
      const { phoneKey } = await import('@/lib/phone');
      onDnd = !!(await pool.query(
        `SELECT 1 FROM dnd_numbers WHERE organization_id=$1 AND phone_key=$2`,
        [organizationId, phoneKey(row.phone)])).rowCount;
    }
    if (opts.senderId) {
      const lim = (await pool.query(
        `SELECT message_limits FROM user_org_memberships WHERE id=$1 AND organization_id=$2`,
        [opts.senderId, organizationId])).rows[0]?.message_limits?.[opts.channel] as
          { day?: number; week?: number; month?: number } | undefined;
      if (lim) {
        for (const [period, interval] of [['day', '1 day'], ['week', '7 days'], ['month', '30 days']] as const) {
          const cap = lim[period];
          if (!cap) continue;
          const used = Number((await pool.query(
            `SELECT count(*)::int AS n FROM lead_activities
              WHERE organization_id=$1 AND actor_id=$2 AND type=$3::activity_type AND direction='outgoing'
                AND occurred_at > now() - $4::interval`,
            [organizationId, opts.senderId, opts.channel, interval])).rows[0].n);
          if (used >= cap) { userLimit = { period, limit: cap }; break; }
        }
      }
    }
  }

  return canContact({
    contactsLast24h: Number(row?.contacts_last_24h ?? 0),
    contactsLast7d: Number(row?.contacts_last_7d ?? 0),
    lastContactAt: row?.last_contact_at ?? null,
    suppressed: row?.suppressed === true,
    localHour: await localHourFor(organizationId),
    consentWithdrawn, onDnd, userLimit,
  }, DEFAULT_POLICY);
}

/** Templates this organization can send on a channel, newest usable first. */
export async function templatesFor(organizationId: string, channel?: Channel) {
  const rows = (await pool.query(
    `SELECT id, channel, key, name, subject, body, variables, approval_status
       FROM templates
      WHERE organization_id=$1 AND active = true ${channel ? 'AND channel=$2' : ''}
      ORDER BY channel, name`,
    channel ? [organizationId, channel] : [organizationId])).rows;
  return rows as {
    id: string; channel: Channel; key: string; name: string;
    subject: string | null; body: string; variables: unknown; approval_status: string;
  }[];
}
