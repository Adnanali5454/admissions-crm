import { credentialsFor } from '@/lib/integrations/store';
import { hmacHex, safeEq } from '@/lib/inbound/signature';
import { settleByRef } from '@/lib/payments/settle';
import { createHmac } from 'node:crypto';

export const dynamic = 'force-dynamic';

/**
 * POST /api/webhooks/payments/{razorpay|stripe|cashfree|easebuzz}?org=
 * Every gateway signs its callbacks differently; each is verified the gateway's own way, the
 * outcome is matched to a payment by the reference stored when the link was made, and a retry
 * is recognised (settling twice would send two receipts).
 */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const org = new URL(req.url).searchParams.get('org');
  if (!org) return Response.json({ error: 'Name the organisation.' }, { status: 400 });
  const creds = await credentialsFor(org, `payments_${provider}`);
  if (!creds) return Response.json({ error: 'That gateway is not connected here.' }, { status: 404 });
  const secret = creds.all.webhook_secret;
  const raw = await req.text();
  let ok = false;
  if (provider === 'razorpay') ok = safeEq(req.headers.get('x-razorpay-signature'), hmacHex(secret, raw));
  else if (provider === 'stripe') {
    const sig = req.headers.get('stripe-signature') ?? '';
    const t = /t=(\d+)/.exec(sig)?.[1]; const v1 = /v1=([a-f0-9]+)/.exec(sig)?.[1];
    ok = !!t && !!v1 && Math.abs(Date.now() / 1000 - Number(t)) < 300 && safeEq(v1, hmacHex(secret, `${t}.${raw}`));
  } else if (provider === 'cashfree') {
    const ts = req.headers.get('x-webhook-timestamp') ?? '';
    ok = safeEq(req.headers.get('x-webhook-signature'), createHmac('sha256', secret).update(ts + raw).digest('base64'));
  } else if (provider === 'easebuzz') ok = safeEq(req.headers.get('x-webhook-secret'), secret);
  if (!ok) return Response.json({ error: 'Bad signature.' }, { status: 401 });

  let ev: Record<string, any>;
  try { ev = JSON.parse(raw); } catch {
    // Easebuzz posts form-encoded bodies.
    ev = Object.fromEntries(new URLSearchParams(raw));
  }
  let ref: string | null = null; let outcome: 'paid' | 'failed' | 'cancelled' | 'refunded' | null = null;
  if (provider === 'razorpay') {
    ref = ev.payload?.payment_link?.entity?.id ?? ev.payload?.payment?.entity?.notes?.payment_ref ?? ev.payload?.payment?.entity?.order_id ?? null;
    outcome = ['payment_link.paid', 'payment.captured', 'order.paid'].includes(ev.event) ? 'paid'
      : ev.event === 'payment.failed' ? 'failed' : ev.event === 'payment_link.cancelled' ? 'cancelled' : ev.event === 'refund.processed' ? 'refunded' : null;
  } else if (provider === 'stripe') {
    const o = ev.data?.object ?? {};
    ref = o.payment_link ?? o.id ?? null;
    outcome = ev.type === 'checkout.session.completed' || ev.type === 'payment_intent.succeeded' ? 'paid'
      : ev.type === 'payment_intent.payment_failed' ? 'failed' : ev.type === 'charge.refunded' ? 'refunded' : null;
  } else if (provider === 'cashfree') {
    ref = ev.data?.link_id ?? ev.data?.order?.order_id ?? null;
    const st = String(ev.data?.link_status ?? ev.data?.payment?.payment_status ?? '').toUpperCase();
    outcome = st === 'PAID' || st === 'SUCCESS' ? 'paid' : st === 'FAILED' ? 'failed' : st === 'EXPIRED' || st === 'CANCELLED' ? 'cancelled' : null;
  } else if (provider === 'easebuzz') {
    ref = ev.txnid ?? null;
    outcome = String(ev.status).toLowerCase() === 'success' ? 'paid' : String(ev.status).toLowerCase() === 'failure' ? 'failed' : null;
  }
  if (!ref || !outcome) return Response.json({ ok: true, ignored: true });
  const r = await settleByRef(org, String(ref), outcome);
  return Response.json({ ok: r.ok, note: r.reason });
}
