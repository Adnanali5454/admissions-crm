import { credentialsFor } from '@/lib/integrations/store';
import { metaSignatureOk, safeEq } from '@/lib/inbound/signature';
import { processLeadgen, type LeadgenChange } from '@/lib/inbound/meta';

export const dynamic = 'force-dynamic';

/** GET — Meta's subscription handshake. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const org = url.searchParams.get('org');
  const creds = org ? await credentialsFor(org, 'meta_leadgen') : null;
  if (url.searchParams.get('hub.mode') === 'subscribe' && creds && safeEq(url.searchParams.get('hub.verify_token'), creds.all.verify_token)) {
    return new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 });
  }
  return new Response('Forbidden', { status: 403 });
}

/**
 * POST — a lead form was filled. The signature is checked against the app secret, the response
 * is immediate (Meta retries slow endpoints), and each lead is fetched, attributed and deduped
 * on its lead id so a redelivery is harmless.
 */
export async function POST(req: Request) {
  const org = new URL(req.url).searchParams.get('org');
  if (!org) return Response.json({ error: 'Name the organisation.' }, { status: 400 });
  const creds = await credentialsFor(org, 'meta_leadgen');
  if (!creds) return Response.json({ error: 'Meta Lead Ads is not connected here.' }, { status: 404 });
  const raw = await req.text();
  if (!metaSignatureOk(creds.all.app_secret, req.headers.get('x-hub-signature-256'), raw)) {
    return Response.json({ error: 'Bad signature.' }, { status: 401 });
  }
  let body: { entry?: { changes?: { field?: string; value?: LeadgenChange }[] }[] };
  try { body = JSON.parse(raw); } catch { return Response.json({ error: 'Unreadable body.' }, { status: 400 }); }
  let n = 0;
  for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
    if (c.field === 'leadgen' && c.value?.leadgen_id) { await processLeadgen(org, c.value); n++; }
  }
  return Response.json({ ok: true, received: n });
}
