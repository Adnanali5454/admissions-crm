/**
 * Meta Lead Ads, direct: the webhook says a form was filled, the Graph API says what was in it.
 *
 * The lead id is kept on the enquiry because conversion events can only be matched back to
 * the ad by it. A failed fetch is queued for retry rather than dropped — a webhook Meta has
 * already acknowledged will not be sent again, so losing it here loses the lead.
 */
import { pool } from '@/db/client';
import { credentialsFor } from '@/lib/integrations/store';
import { ingestLead, type IngestOutcome } from './leads';

export interface LeadgenChange {
  leadgen_id: string; form_id?: string; ad_id?: string; adgroup_id?: string; page_id?: string; created_time?: number;
}

const FIELD_MAP: Record<string, keyof import('./leads').InboundLead> = {
  full_name: 'name', first_name: 'firstName', last_name: 'lastName', email: 'email',
  phone_number: 'phone', phone: 'phone', date_of_birth: 'dateOfBirth', dob: 'dateOfBirth',
};

export async function processLeadgen(organizationId: string, change: LeadgenChange): Promise<IngestOutcome | { kind: 'retry'; reason: string }> {
  const creds = await credentialsFor(organizationId, 'meta_leadgen');
  if (!creds) return { kind: 'rejected', reason: 'Meta Lead Ads is not connected.' };
  const v = creds.all;
  let fields: { name: string; values: string[] }[] = [];
  let adId = change.ad_id ?? null; let adSet = change.adgroup_id ?? null; let formId = change.form_id ?? null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${v.api_version || 'v21.0'}/${encodeURIComponent(change.leadgen_id)}?fields=field_data,ad_id,adset_id,form_id,campaign_id,campaign_name,platform&access_token=${encodeURIComponent(v.page_access_token)}`,
      { signal: AbortSignal.timeout(15_000) });
    const out = await res.json() as { field_data?: { name: string; values: string[] }[]; ad_id?: string; adset_id?: string; form_id?: string; campaign_name?: string; platform?: string };
    if (!res.ok) throw new Error(JSON.stringify(out).slice(0, 200));
    fields = out.field_data ?? [];
    adId = out.ad_id ?? adId; adSet = out.adset_id ?? adSet; formId = out.form_id ?? formId;
    const input: import('./leads').InboundLead = { leadgenId: change.leadgen_id, adId, adSetId: adSet, formId, campaign: out.campaign_name ?? null, platform: out.platform ?? null, consent: true, extra: {} };
    for (const f of fields) {
      const key = FIELD_MAP[f.name.toLowerCase()];
      if (key) (input as Record<string, unknown>)[key] = f.values?.[0] ?? null;
      else (input.extra as Record<string, unknown>)[f.name] = f.values?.[0] ?? null;
    }
    const group = v.default_channel_group
      ? v.default_channel_group
      : (await pool.query(
          `SELECT g.id FROM channel_groups g JOIN sources s ON s.id=g.source_id
            WHERE g.organization_id=$1 AND lower(s.name) IN ('meta','facebook') AND g.active ORDER BY g.created_at LIMIT 1`, [organizationId])).rows[0]?.id ?? null;
    return await ingestLead({
      id: null, name: 'Meta Lead Ads', organizationId, channelGroupId: group, defaultMedium: null, defaultCampaign: null,
      journey: 'lead', dailyCap: null, origin: 'live_api', captureChannel: 'meta_form',
    }, input, { change, fields });
  } catch (e) {
    await pool.query(
      `INSERT INTO intake_log (organization_id, kind, outcome, request, response) VALUES ($1,'meta_leadgen','error',$2::jsonb,$3::jsonb)`,
      [organizationId, JSON.stringify(change), JSON.stringify({ error: String((e as Error).message) })]);
    await pool.query(
      `INSERT INTO jobs (organization_id, kind, payload, run_at) VALUES ($1,'meta_leadgen_fetch',$2::jsonb, now() + interval '1 minute')`,
      [organizationId, JSON.stringify(change)]);
    return { kind: 'retry', reason: String((e as Error).message) };
  }
}
