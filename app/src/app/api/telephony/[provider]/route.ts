/**
 * POST /api/telephony/{provider} — a call event from a telephony provider.
 *
 * Six providers, six payload shapes, one decision. The normalisers below are the
 * only place a provider's vocabulary exists; everything after that runs on one
 * shape, which is what makes the routing rules testable without any of them.
 *
 * Three properties this endpoint has to hold, because it is public by necessity —
 * a provider cannot sign in.
 *
 * **It authenticates by shared secret.** Each provider's integration carries one,
 * and a request without it is refused. Without that, anyone who finds the URL can
 * write calls into somebody's CRM, and call volume is what half the reporting
 * measures.
 *
 * **It is idempotent.** Providers retry, and a retried webhook must not produce a
 * second call on somebody's timeline. The provider's own call id is unique per
 * organisation, so a duplicate is recognised and answered as success.
 *
 * **It never fails silently.** A call it cannot place is written down with the
 * reason, which is what makes "we never got that call" a question with an answer.
 */
import { pool } from '@/db/client';
import { decide, normaliseNumber, type InboundCall, type DidConfig } from '@/lib/telephony/inbound';
import { timingSafeEqual } from 'node:crypto';

export const dynamic = 'force-dynamic';

const KNOWN = new Set([
  'telephony_exotel', 'telephony_mcube', 'telephony_knowlarity',
  'telephony_tata', 'telephony_myoperator', 'ai_voice_agent',
]);

type Raw = Record<string, unknown>;
const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Each provider's payload, in one shape.
 *
 * Deliberately forgiving about key names — providers rename fields between API
 * versions and a webhook that 500s on an unexpected key loses the call rather than
 * the field. Anything genuinely missing becomes null and is handled downstream.
 */
function normalise(provider: string, b: Raw): InboundCall {
  const pick = (...keys: string[]): unknown => {
    for (const k of keys) if (b[k] !== undefined && b[k] !== null && b[k] !== '') return b[k];
    return null;
  };

  const direction = String(pick('Direction', 'direction', 'call_type', 'CallType') ?? 'inbound')
    .toLowerCase().includes('out') ? 'outbound' : 'inbound';

  const statusRaw = String(pick('Status', 'status', 'call_status', 'CallStatus', 'dialstatus') ?? '').toLowerCase();
  const status = statusRaw.includes('answer') || statusRaw === 'completed' ? 'answered'
    : statusRaw.includes('miss') || statusRaw.includes('no-answer') || statusRaw === 'noanswer' ? 'missed'
    : statusRaw.includes('busy') ? 'busy'
    : statusRaw ? 'failed' : null;

  const when = str(pick('StartTime', 'start_time', 'call_time', 'timestamp', 'date_time'));
  const parsed = when ? new Date(when) : null;

  return {
    provider,
    providerCallId: str(pick('CallSid', 'call_id', 'callid', 'uuid', 'id', 'sid')),
    // "From" on an inbound call is the caller; on an outbound one it is our own
    // number, and the person is at "To". Normalised so the rest never has to care.
    fromNumber: direction === 'inbound'
      ? str(pick('From', 'from', 'caller_id_number', 'callerid', 'customer_number'))
      : str(pick('To', 'to', 'destination', 'called_number', 'customer_number')),
    toNumber: direction === 'inbound'
      ? str(pick('To', 'to', 'DialWhomNumber', 'called_number', 'did', 'virtual_number', 'CallTo'))
      : str(pick('From', 'from', 'caller_id_number', 'did', 'virtual_number')),
    status,
    durationSeconds: num(pick('DialCallDuration', 'duration', 'call_duration', 'ConversationDuration')),
    recordingUrl: str(pick('RecordingUrl', 'recording_url', 'recordingurl', 'record_url')),
    occurredAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(),
  };
}

function secretMatches(given: string | null, expected: string | null): boolean {
  if (!expected) return false;
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!KNOWN.has(provider)) {
    return Response.json({ error: 'Unknown provider.' }, { status: 404 });
  }

  const url = new URL(req.url);
  const orgId = url.searchParams.get('org');
  if (!orgId) {
    return Response.json({ error: 'Name the organisation this webhook belongs to.' }, { status: 400 });
  }

  /* ── authentication ─────────────────────────────────────────────── */
  const { credentialsFor } = await import('@/lib/integrations/store');
  const creds = await credentialsFor(orgId, provider);
  if (!creds) return Response.json({ error: 'That provider is not connected here.' }, { status: 404 });

  const expected = (creds.all.webhook_secret ?? creds.all.api_key ?? creds.all.api_token
    ?? creds.all.access_token ?? null) as string | null;
  const given = req.headers.get('x-webhook-secret')
    ?? url.searchParams.get('secret')
    ?? req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    ?? null;
  if (!secretMatches(given, expected)) {
    return Response.json({ error: 'Not authorised.' }, { status: 401 });
  }

  /* ── the payload, in whatever shape it arrives ──────────────────── */
  let body: Raw = {};
  const type = req.headers.get('content-type') ?? '';
  try {
    if (type.includes('json')) body = (await req.json()) as Raw;
    else {
      const text = await req.text();
      body = Object.fromEntries(new URLSearchParams(text));
    }
  } catch {
    return Response.json({ error: 'Unreadable body.' }, { status: 400 });
  }

  const call = normalise(provider, body);

  /* ── idempotency ────────────────────────────────────────────────── */
  if (call.providerCallId) {
    const seen = (await pool.query(
      `SELECT id FROM call_events
        WHERE organization_id=$1 AND provider=$2 AND provider_call_id=$3`,
      [orgId, provider, call.providerCallId])).rows[0];
    // A retry is not a second call. Answering 200 is what stops the provider
    // retrying forever and stops the timeline filling with duplicates.
    if (seen) return Response.json({ ok: true, duplicate: true, id: seen.id });
  }

  const dids = (await pool.query(
    `SELECT id, number, label, membership_id AS "membershipId",
            inbound_stage_id AS "inboundStageId",
            inbound_channel_group_id AS "inboundChannelGroupId",
            inbound_campaign AS "inboundCampaign",
            creates_leads AS "createsLeads", active
       FROM did_numbers WHERE organization_id=$1`, [orgId])).rows as DidConfig[];

  const from = normaliseNumber(call.fromNumber);
  const match = from
    ? (await pool.query(
        `SELECT id FROM leads
          WHERE organization_id=$1 AND deleted_at IS NULL
            AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2
          ORDER BY created_at LIMIT 1`, [orgId, from])).rows[0]
    : null;

  const decision = decide(call, dids, () => (match?.id as string) ?? null);

  let leadId: string | null = null;
  let outcome = 'unattributed';
  let reason: string | null = null;
  let membershipId: string | null = null;

  if (decision.action === 'match') {
    leadId = decision.leadId;
    membershipId = decision.membershipId;
    outcome = 'matched_lead';
  } else if (decision.action === 'create') {
    membershipId = decision.membershipId;
    const stage = decision.stageId ?? (await pool.query(
      `SELECT id FROM stages WHERE organization_id=$1 AND is_default=true LIMIT 1`, [orgId])).rows[0]?.id ?? null;
    const journey = (await pool.query(
      `SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [orgId])).rows[0]?.id ?? null;
    const group = decision.channelGroupId
      ? (await pool.query(
          `SELECT channel_id, source_id FROM channel_groups WHERE id=$1 AND organization_id=$2`,
          [decision.channelGroupId, orgId])).rows[0]
      : null;

    const lead = (await pool.query(
      `INSERT INTO leads (organization_id, reference, journey_id, stage_id, phone,
                          primary_channel_id, primary_source_id, primary_campaign, assignee_id)
       VALUES ($1, 'L-' || to_char(now(),'YYMMDD') || '-' || to_hex(nextval('lead_ref_seq')),
               $2,$3,$4,$5,$6,$7,$8)
       RETURNING id`,
      [orgId, journey, stage, call.fromNumber,
       group?.channel_id ?? null, group?.source_id ?? null, decision.campaign, decision.membershipId])).rows[0];
    leadId = lead.id as string;
    outcome = 'created_lead';
    reason = 'A number we had not seen called in.';

    await pool.query(
      `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, campaign)
       VALUES ($1,$2,1,$3,$4,$5)`,
      [orgId, leadId, group?.channel_id ?? null, group?.source_id ?? null, decision.campaign]);
  } else {
    reason = decision.reason;
  }

  const event = (await pool.query(
    `INSERT INTO call_events
       (organization_id, provider, provider_call_id, direction, from_number, to_number,
        did_id, lead_id, membership_id, status, duration_seconds, recording_url,
        outcome, reason, payload, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
     RETURNING id`,
    [orgId, provider, call.providerCallId, 'inbound', call.fromNumber, call.toNumber,
     decision.action === 'record_only' ? decision.didId : decision.didId,
     leadId, membershipId, call.status, call.durationSeconds, call.recordingUrl,
     outcome, reason, JSON.stringify(body), call.occurredAt])).rows[0];

  /* The timeline entry, and only for a call that reached a lead. A call nobody can
     place has nowhere to go but the call log, which is exactly where it went. */
  if (leadId) {
    const { recordActivity } = await import('@/lib/activity/record');
    await recordActivity({
      organizationId: orgId, leadId, type: 'call', actorId: membershipId,
      actorKind: membershipId ? 'user' : 'system',
      direction: 'incoming',
      // The provider's status vocabulary was already narrowed to ours in normalise();
      // anything that is not one of the three the counters understand is left unset
      // rather than written as a value nothing reads.
      callStatus: call.status === 'answered' ? 'answered'
        : call.status === 'missed' ? 'missed'
        : call.status ? 'unanswered' : null,
      durationSeconds: call.durationSeconds ?? undefined,
      phoneUsed: call.fromNumber,
      body: `Incoming call${call.status ? ` — ${call.status}` : ''}${call.durationSeconds ? `, ${call.durationSeconds}s` : ''}.`,
    });

    if (outcome === 'created_lead') {
      const { dispatch } = await import('@/lib/automation/ports');
      await dispatch({ trigger: 'lead_created', organizationId: orgId, leadId });
    }
  }

  return Response.json({ ok: true, id: event.id, outcome, leadId, reason });
}
