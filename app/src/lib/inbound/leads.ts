/**
 * Taking a lead in from the outside — the one path every intake endpoint, the Meta
 * webhook and the WhatsApp "unknown number" capture go through.
 *
 * What it guarantees, each of which the product it replaced got wrong:
 *  - A returning person is a re-enquiry with its own attribution row, not a duplicate and
 *    not an overwrite of the first source.
 *  - A different phone for the same email (or the same alternate number) is flagged into a
 *    duplicate group for a human to look at. Nothing is merged silently.
 *  - Attribution is whole: campaign, ad set, ad, form and the Meta lead id are kept, because
 *    the lead id is what lets conversion events be matched back to the ad.
 *  - The raw body is kept for replay.
 *  - Consent the sender asserts is recorded with the channel it came through.
 *  - A source's daily cap is honoured and a refusal is logged, not dropped.
 */
import { clipName } from '@/lib/leads/contact-validation';
import { pool } from '@/db/client';
import { phoneKey } from '@/lib/phone';
import { recordConsent, setDateOfBirth } from '@/lib/consent/ledger';

export interface InboundLead {
  firstName?: string | null; lastName?: string | null; name?: string | null;
  phone?: string | null; email?: string | null; alternatePhone?: string | null;
  courseId?: string | null; campaign?: string | null; medium?: string | null;
  adSetId?: string | null; adId?: string | null; formId?: string | null; leadgenId?: string | null;
  utmSource?: string | null; utmCampaign?: string | null; platform?: string | null;
  sourceCode?: string | null; referralCode?: string | null;
  dateOfBirth?: string | null;
  consent?: boolean | null;
  extra?: Record<string, unknown>;
}

export interface IntakeSourceCfg {
  id: string | null; name: string; organizationId: string;
  channelGroupId: string | null; defaultMedium: string | null; defaultCampaign: string | null;
  journey: 'lead' | 'raw'; dailyCap: number | null; origin: 'live_api' | 'live_form';
  captureChannel: 'meta_form' | 'web_form' | 'whatsapp_optin' | 'sms_optin';
}

export type IngestOutcome =
  | { kind: 'created'; leadId: string }
  | { kind: 'reenquiry'; leadId: string }
  | { kind: 'duplicate_event'; leadId: string }
  | { kind: 'capped' }
  | { kind: 'rejected'; reason: string };

const clean = (v: unknown) => { const s = String(v ?? '').trim(); return s === '' ? null : s; };

export async function ingestLead(src: IntakeSourceCfg, input: InboundLead, raw?: unknown, ip?: string | null): Promise<IngestOutcome> {
  const org = src.organizationId;
  const log = async (outcome: string, leadId: string | null, response?: unknown) => {
    await pool.query(
      `INSERT INTO intake_log (organization_id, source_id, kind, outcome, lead_id, ip, request, response)
       VALUES ($1,$2,'lead',$3,$4,$5,$6::jsonb,$7::jsonb)`,
      [org, src.id, outcome, leadId, ip ?? null, JSON.stringify(raw ?? input), JSON.stringify(response ?? {})]);
  };
  if (raw !== undefined) {
    await pool.query(`INSERT INTO raw_payloads (organization_id, source, body) VALUES ($1,$2,$3::jsonb)`,
      [org, src.name, JSON.stringify(raw)]);
  }

  const phone = clean(input.phone);
  const email = clean(input.email)?.toLowerCase() ?? null;
  const alt = clean(input.alternatePhone);
  if (!phone && !email) { await log('rejected', null, { reason: 'no phone or email' }); return { kind: 'rejected', reason: 'A lead needs a phone number or an email address.' }; }

  // The same Meta lead delivered twice (a retry) is an event, not a person: stop here.
  if (input.leadgenId) {
    const seen = (await pool.query(
      `SELECT lead_id FROM lead_sources WHERE organization_id=$1 AND leadgen_id=$2 LIMIT 1`, [org, input.leadgenId])).rows[0];
    if (seen) { await log('duplicate', seen.lead_id, { reason: 'leadgen_id already received' }); return { kind: 'duplicate_event', leadId: seen.lead_id }; }
  }

  if (src.dailyCap) {
    const today = Number((await pool.query(
      `SELECT count(*)::int AS n FROM intake_log WHERE source_id=$1 AND outcome IN ('created','reenquiry') AND at > date_trunc('day', now())`,
      [src.id])).rows[0].n);
    if (today >= src.dailyCap) { await log('capped', null, { cap: src.dailyCap }); return { kind: 'capped' }; }
  }

  const key = phone ? phoneKey(phone) : '';
  const existing = (await pool.query(
    `SELECT id, is_minor FROM leads
      WHERE organization_id=$1 AND deleted_at IS NULL
        AND ( ($2 <> '' AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2)
           OR ($3::text IS NOT NULL AND lower(email) = $3) )
      ORDER BY created_at LIMIT 1`, [org, key, email])).rows[0];

  const group = src.channelGroupId
    ? (await pool.query(`SELECT channel_id, source_id FROM channel_groups WHERE id=$1 AND organization_id=$2`, [src.channelGroupId, org])).rows[0]
    : null;
  const mediumId = input.medium || src.defaultMedium
    ? (await pool.query(`SELECT id FROM mediums WHERE organization_id=$1 AND lower(name)=lower($2) LIMIT 1`, [org, input.medium ?? src.defaultMedium])).rows[0]?.id ?? null
    : null;
  const campaign = clean(input.campaign) ?? src.defaultCampaign;

  const sourceCols = [input.adSetId, input.adId, input.formId, input.leadgenId, input.utmSource, input.utmCampaign, input.sourceCode, input.platform].map(clean);
  const { recordActivity } = await import('@/lib/activity/record');
  const { dispatch } = await import('@/lib/automation/ports');

  const consentOf = async (leadId: string) => {
    if (input.consent === true) {
      await recordConsent({
        organizationId: org, leadId, purposes: ['calling', 'whatsapp', 'sms', 'email_marketing'],
        channel: src.captureChannel, evidenceRef: src.id ? `intake:${src.id}` : null,
      });
    } else if (input.consent === false) {
      await recordConsent({ organizationId: org, leadId, purposes: ['calling', 'whatsapp', 'sms', 'email_marketing'], status: 'unknown_legacy', channel: src.captureChannel });
    }
  };

  if (existing) {
    const rank = Number((await pool.query(`SELECT coalesce(max(rank),0)+1 AS n FROM lead_sources WHERE lead_id=$1`, [existing.id])).rows[0].n);
    await pool.query(
      `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, medium_id, campaign, taxonomy_node_id,
                                 ad_set_id, ad_id, form_id, leadgen_id, utm_source, utm_campaign, source_code, platform)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [org, existing.id, rank, group?.channel_id ?? null, group?.source_id ?? null, mediumId, campaign, input.courseId ?? null, ...sourceCols]);
    await pool.query(`UPDATE leads SET is_reenquiry=true, contact_suppressed_at=NULL, updated_at=now() WHERE id=$1`, [existing.id]);
    await pool.query(`UPDATE lead_scores SET frozen=false WHERE lead_id=$1`, [existing.id]);
    await recordActivity({
      organizationId: org, leadId: existing.id, type: 'reenquiry', actorKind: 'system', origin: src.origin === 'live_api' ? 'api' : 'webhook',
      body: `Enquired again through ${src.name}.`, scoringKey: 'lead_reenquiry',
    });
    await consentOf(existing.id);
    await log('reenquiry', existing.id);
    await dispatch({ trigger: 'reenquiry', organizationId: org, leadId: existing.id });
    return { kind: 'reenquiry', leadId: existing.id };
  }

  const journey = (await pool.query(`SELECT id FROM journeys WHERE organization_id=$1 AND key=$2`, [org, src.journey])).rows[0]?.id;
  const stage = src.journey === 'raw' ? null : (await pool.query(`SELECT id FROM stages WHERE organization_id=$1 AND is_default=true LIMIT 1`, [org])).rows[0]?.id ?? null;
  const [first, ...rest] = (clean(input.firstName) ?? clean(input.name) ?? '').split(/\s+/);
  const lastName = clean(input.lastName) ?? (rest.length ? rest.join(' ') : null);
  const lead = (await pool.query(
    `INSERT INTO leads (organization_id, reference, journey_id, stage_id, first_name, last_name, email, phone, alternate_phone,
                        primary_channel_id, primary_source_id, primary_medium_id, primary_campaign, creation_source, owner_since)
     VALUES ($1, 'L-' || to_char(now(),'YYMMDD') || '-' || to_hex(nextval('lead_ref_seq')),
             $2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now()) RETURNING id`,
    [org, journey, stage, clipName(first || null), clipName(lastName), email, phone, alt, group?.channel_id ?? null, group?.source_id ?? null, mediumId, campaign, src.origin])).rows[0];
  await pool.query(
    `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, medium_id, campaign, taxonomy_node_id,
                               ad_set_id, ad_id, form_id, leadgen_id, utm_source, utm_campaign, source_code, platform)
     VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [org, lead.id, group?.channel_id ?? null, group?.source_id ?? null, mediumId, campaign, input.courseId ?? null, ...sourceCols]);
  if (input.courseId) {
    await pool.query(`INSERT INTO lead_preferences (organization_id, lead_id, rank, taxonomy_node_id) VALUES ($1,$2,1,$3)`, [org, lead.id, input.courseId]);
  }
  if (input.dateOfBirth) await setDateOfBirth(org, lead.id, input.dateOfBirth);
  if (input.referralCode) {
    await pool.query(
      `UPDATE referrals SET referred_lead_id=$3, status='lead_created' WHERE organization_id=$1 AND code=$2 AND referred_lead_id IS NULL`,
      [org, input.referralCode, lead.id]);
  }

  // Same person under a second phone: flag, never merge.
  if (email || alt) {
    const sibling = (await pool.query(
      `SELECT id FROM leads WHERE organization_id=$1 AND id<>$2 AND deleted_at IS NULL
          AND ( ($3::text IS NOT NULL AND lower(email)=$3)
             OR ($4::text IS NOT NULL AND right(regexp_replace(coalesce(phone,alternate_phone,''),'\\D','','g'),10)=right(regexp_replace($4,'\\D','','g'),10)) )
        LIMIT 1`, [org, lead.id, email, alt])).rows[0];
    if (sibling) {
      const { flagDuplicate } = await import('@/lib/leads/duplicates');
      await flagDuplicate(org, [sibling.id, lead.id], email ? 'same_email' : 'same_alt_phone');
    }
  }

  await consentOf(lead.id);
  await recordActivity({
    organizationId: org, leadId: lead.id, type: 'lead_created', actorKind: 'system',
    origin: src.origin === 'live_api' ? 'api' : 'webhook', body: `Received from ${src.name}.`,
  });
  await log('created', lead.id);
  await dispatch({ trigger: 'lead_created', organizationId: org, leadId: lead.id });
  return { kind: 'created', leadId: lead.id };
}
