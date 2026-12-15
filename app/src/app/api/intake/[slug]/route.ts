import { pool } from '@/db/client';
import { sha256, readKey } from '@/lib/auth/apikey';
import { ingestLead, type InboundLead } from '@/lib/inbound/leads';

export const dynamic = 'force-dynamic';

/**
 * POST /api/intake/{slug} — a third party (a publisher, a landing page, an aggregator) posts a
 * lead. One endpoint per source; the key goes in the `x-api-key` header, never the URL.
 * The source carries its own default medium and campaign and a daily cap, and every request
 * — accepted or refused — is in the intake log with the body that arrived.
 */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const given = readKey(req);
  if (!given) return Response.json({ error: 'Send the source key in the x-api-key header.' }, { status: 401 });
  const src = (await pool.query(
    `SELECT * FROM intake_sources WHERE slug=$1 AND key_hash=$2 AND active`, [slug, sha256(given)])).rows[0];
  if (!src) return Response.json({ error: 'Not authorised.' }, { status: 401 });

  let body: Record<string, unknown> = {};
  try {
    const ct = req.headers.get('content-type') ?? '';
    body = ct.includes('json') ? await req.json() : Object.fromEntries(new URLSearchParams(await req.text()));
  } catch { return Response.json({ error: 'Unreadable body.' }, { status: 400 }); }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return Response.json({ error: 'Body must be an object.' }, { status: 400 });

  const g = (...k: string[]) => { for (const x of k) if (body[x] != null && body[x] !== '') return String(body[x]); return null; };
  const lead: InboundLead = {
    firstName: g('first_name', 'firstName'), lastName: g('last_name', 'lastName'), name: g('name', 'full_name'),
    phone: g('phone', 'mobile', 'phone_number'), email: g('email'), alternatePhone: g('alternate_phone', 'alt_phone'),
    campaign: g('campaign', 'utm_campaign'), medium: g('medium'),
    adSetId: g('ad_set_id'), adId: g('ad_id'), formId: g('form_id'), leadgenId: g('leadgen_id'),
    utmSource: g('utm_source'), utmCampaign: g('utm_campaign'), platform: g('platform'),
    sourceCode: g('source_code'), referralCode: g('referral_code'), dateOfBirth: g('date_of_birth', 'dob'),
    consent: body.consent === undefined ? null : ['true', '1', 'yes', 'on'].includes(String(body.consent).toLowerCase()),
    courseId: g('course_id'),
  };
  const out = await ingestLead({
    id: src.id, name: src.name, organizationId: src.organization_id, channelGroupId: src.channel_group_id,
    defaultMedium: src.default_medium, defaultCampaign: src.default_campaign, journey: src.journey,
    dailyCap: src.daily_cap, origin: 'live_api', captureChannel: 'web_form',
  }, lead, body, req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null);

  if (out.kind === 'rejected') return Response.json({ error: out.reason }, { status: 422 });
  if (out.kind === 'capped') return Response.json({ error: 'Daily cap reached for this source.' }, { status: 429 });
  return Response.json({ ok: true, result: out.kind, leadId: out.leadId }, { status: out.kind === 'created' ? 201 : 200 });
}
