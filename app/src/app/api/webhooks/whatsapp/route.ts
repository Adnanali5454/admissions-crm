import { pool } from '@/db/client';
import { credentialsFor } from '@/lib/integrations/store';
import { metaSignatureOk, safeEq } from '@/lib/inbound/signature';
import { phoneKey } from '@/lib/phone';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const org = url.searchParams.get('org');
  const creds = org ? await credentialsFor(org, 'whatsapp_meta') : null;
  if (url.searchParams.get('hub.mode') === 'subscribe' && creds && safeEq(url.searchParams.get('hub.verify_token'), creds.all.verify_token)) {
    return new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 });
  }
  return new Response('Forbidden', { status: 403 });
}

const STOP = /^\s*(stop|unsubscribe|opt\s*out|cancel)\s*$/i;

/**
 * POST — WhatsApp inbound messages and delivery receipts.
 *
 * An inbound message lands on the lead's timeline from the lead (so the conversation lives in
 * the CRM, not on a personal phone). "STOP" is an opt-out and is honoured at once: consent for
 * WhatsApp is withdrawn and nothing further can be sent. A message from a number we do not
 * know becomes a lead only when the organisation has switched that on.
 */
export async function POST(req: Request) {
  const org = new URL(req.url).searchParams.get('org');
  if (!org) return Response.json({ error: 'Name the organisation.' }, { status: 400 });
  const creds = await credentialsFor(org, 'whatsapp_meta');
  if (!creds) return Response.json({ error: 'WhatsApp is not connected here.' }, { status: 404 });
  const raw = await req.text();
  if (!metaSignatureOk(creds.all.app_secret, req.headers.get('x-hub-signature-256'), raw)) {
    return Response.json({ error: 'Bad signature.' }, { status: 401 });
  }
  let body: { entry?: { changes?: { value?: {
    messages?: { id: string; from: string; type: string; text?: { body: string } }[];
    statuses?: { id: string; status: string; recipient_id?: string; errors?: { title?: string }[] }[];
    contacts?: { profile?: { name?: string } }[];
  } }[] }[] };
  try { body = JSON.parse(raw); } catch { return Response.json({ error: 'Unreadable body.' }, { status: 400 }); }

  const settings = (await pool.query(`SELECT settings FROM organizations WHERE id=$1`, [org])).rows[0]?.settings ?? {};
  const { recordActivity } = await import('@/lib/activity/record');
  const { recordConsent } = await import('@/lib/consent/ledger');
  let inbound = 0, receipts = 0;

  for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
    const v = c.value ?? {};
    for (const st of v.statuses ?? []) {
      const delivery = st.status === 'failed' ? 'failed' : st.status;
      const r = await pool.query(
        `UPDATE lead_activities SET payload = payload || jsonb_build_object('delivery', $3::text, 'deliveryError', $4::text)
          WHERE organization_id=$1 AND payload->>'providerMessageId'=$2`,
        [org, st.id, delivery, st.errors?.[0]?.title ?? null]);
      if (r.rowCount) receipts++;
    }
    for (const m of v.messages ?? []) {
      const key = phoneKey(m.from);
      let lead = (await pool.query(
        `SELECT id FROM leads WHERE organization_id=$1 AND deleted_at IS NULL
            AND right(regexp_replace(coalesce(phone,''),'\\D','','g'),10)=$2 ORDER BY created_at LIMIT 1`, [org, key])).rows[0];
      const text = m.text?.body ?? `[${m.type}]`;
      if (!lead && settings.capture_unknown_whatsapp) {
        const { ingestLead } = await import('@/lib/inbound/leads');
        const name = v.contacts?.[0]?.profile?.name ?? null;
        const out = await ingestLead({
          id: null, name: 'WhatsApp (unknown number)', organizationId: org, channelGroupId: null, defaultMedium: null, defaultCampaign: null,
          journey: 'raw', dailyCap: null, origin: 'live_api', captureChannel: 'whatsapp_optin',
        }, { name, phone: m.from, consent: true }, m);
        if ('leadId' in out) lead = { id: out.leadId };
      }
      if (!lead) continue;
      await recordActivity({
        organizationId: org, leadId: lead.id, type: 'whatsapp', actorKind: 'applicant', direction: 'incoming',
        origin: 'webhook', body: text, payload: { providerMessageId: m.id },
      });
      inbound++;
      if (STOP.test(text)) {
        await recordConsent({ organizationId: org, leadId: lead.id, purposes: ['whatsapp'], status: 'withdrawn', channel: 'whatsapp_optin', evidenceRef: `whatsapp:${m.id}` });
        await recordActivity({ organizationId: org, leadId: lead.id, type: 'note_added', actorKind: 'system', body: 'Replied STOP — WhatsApp consent withdrawn.', scoringKey: 'whatsapp_unsubscribed' });
      }
    }
  }
  return Response.json({ ok: true, inbound, receipts });
}
