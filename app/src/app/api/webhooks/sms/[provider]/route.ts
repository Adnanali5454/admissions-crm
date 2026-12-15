import { pool } from '@/db/client';
import { credentialsFor } from '@/lib/integrations/store';
import { safeEq } from '@/lib/inbound/signature';

export const dynamic = 'force-dynamic';

/**
 * POST /api/webhooks/sms/{provider}?org= — a delivery report. Authenticated by a shared secret in
 * the `x-webhook-secret` header (the provider's auth key by default), matched to the send by the
 * provider's own message id, and recorded on that message's timeline entry.
 */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const org = new URL(req.url).searchParams.get('org');
  if (!org) return Response.json({ error: 'Name the organisation.' }, { status: 400 });
  const creds = await credentialsFor(org, `sms_${provider}`);
  if (!creds) return Response.json({ error: 'That provider is not connected here.' }, { status: 404 });
  const expected = creds.all.webhook_secret ?? creds.all.auth_key;
  if (!safeEq(req.headers.get('x-webhook-secret'), expected)) return Response.json({ error: 'Not authorised.' }, { status: 401 });
  let body: Record<string, unknown> = {};
  try {
    const ct = req.headers.get('content-type') ?? '';
    body = ct.includes('json') ? await req.json() : Object.fromEntries(new URLSearchParams(await req.text()));
  } catch { return Response.json({ error: 'Unreadable body.' }, { status: 400 }); }
  const list = Array.isArray(body) ? body as Record<string, unknown>[] : [body];
  let n = 0;
  for (const r of list) {
    const id = String(r.request_id ?? r.SessionId ?? r.id ?? '');
    const status = String(r.status ?? r.Status ?? '').toLowerCase();
    if (!id || !status) continue;
    const delivery = status.startsWith('deliver') ? 'delivered' : status.startsWith('fail') || status.includes('reject') ? 'failed' : status;
    const u = await pool.query(
      `UPDATE lead_activities SET payload = payload || jsonb_build_object('delivery', $3::text)
        WHERE organization_id=$1 AND payload->>'providerMessageId'=$2`, [org, id, delivery]);
    n += u.rowCount ?? 0;
  }
  return Response.json({ ok: true, updated: n });
}
