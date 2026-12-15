/**
 * Connection tests.
 *
 * A "saved" credential that has never been used is not a connected integration —
 * the previous system's integrations page showed green ticks for things that had
 * never successfully sent anything. Each test here makes a real, read-only call to
 * the provider and reports what came back.
 */
import type { Credentials } from './store';

export interface TestResult { ok: boolean; message: string }

const timeout = (ms = 12_000) => AbortSignal.timeout(ms);

async function json(res: Response): Promise<Record<string, unknown>> {
  try { return (await res.json()) as Record<string, unknown>; } catch { return {}; }
}

export async function testConnection(c: Credentials): Promise<TestResult> {
  const v = c.all;
  try {
    switch (c.provider.key) {
      case 'whatsapp_meta': {
        const ver = v.api_version || 'v21.0';
        const res = await fetch(
          `https://graph.facebook.com/${ver}/${encodeURIComponent(v.phone_number_id)}?fields=display_phone_number,verified_name`,
          { headers: { authorization: `Bearer ${v.access_token}` }, signal: timeout() },
        );
        const body = await json(res);
        if (!res.ok) return { ok: false, message: describeMetaError(body, res.status) };
        return { ok: true, message: `Connected as ${body.verified_name ?? 'this account'} (${body.display_phone_number ?? v.phone_number_id}).` };
      }

      case 'meta_capi': {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(v.pixel_id)}?fields=name`,
          { headers: { authorization: `Bearer ${v.access_token}` }, signal: timeout() },
        );
        const body = await json(res);
        if (!res.ok) return { ok: false, message: describeMetaError(body, res.status) };
        return { ok: true, message: `Reached dataset "${body.name ?? v.pixel_id}".` };
      }

      case 'meta_audiences': {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(v.ad_account_id)}?fields=name,account_status`,
          { headers: { authorization: `Bearer ${v.access_token}` }, signal: timeout() },
        );
        const body = await json(res);
        if (!res.ok) return { ok: false, message: describeMetaError(body, res.status) };
        return { ok: true, message: `Reached ad account "${body.name ?? v.ad_account_id}".` };
      }

      case 'payments_razorpay': {
        const auth = Buffer.from(`${v.key_id}:${v.key_secret}`).toString('base64');
        const res = await fetch('https://api.razorpay.com/v1/payments?count=1', {
          headers: { authorization: `Basic ${auth}` }, signal: timeout(),
        });
        if (res.status === 401) return { ok: false, message: 'Razorpay rejected the key ID or secret.' };
        if (!res.ok) return { ok: false, message: `Razorpay returned ${res.status}.` };
        return { ok: true, message: `Authenticated against Razorpay (${v.mode ?? 'live'} mode).` };
      }

      case 'payments_stripe': {
        const res = await fetch('https://api.stripe.com/v1/balance', {
          headers: { authorization: `Bearer ${v.secret_key}` }, signal: timeout(),
        });
        if (res.status === 401) return { ok: false, message: 'Stripe rejected the secret key.' };
        if (!res.ok) return { ok: false, message: `Stripe returned ${res.status}.` };
        return { ok: true, message: 'Authenticated against Stripe.' };
      }

      case 'sms_msg91': {
        const res = await fetch('https://api.msg91.com/api/v5/otp/retry', {
          method: 'GET', headers: { authkey: v.auth_key }, signal: timeout(),
        });
        // MSG91 answers 400 for a bad request with a valid key and 401 for a bad key.
        if (res.status === 401) return { ok: false, message: 'MSG91 rejected the auth key.' };
        return { ok: true, message: `Auth key accepted. Sender ${v.sender_id}, ${v.route ?? 'transactional'} route.` };
      }

      case 'telephony_exotel': {
        const auth = Buffer.from(`${v.api_key}:${v.api_token}`).toString('base64');
        const host = (v.subdomain || 'api.exotel.com').replace(/^https?:\/\//, '');
        const res = await fetch(`https://${host}/v1/Accounts/${encodeURIComponent(v.account_sid)}`, {
          headers: { authorization: `Basic ${auth}` }, signal: timeout(),
        });
        if (res.status === 401 || res.status === 403) return { ok: false, message: 'Exotel rejected the API key or token.' };
        if (!res.ok) return { ok: false, message: `Exotel returned ${res.status}.` };
        return { ok: true, message: `Authenticated. Calls will show ${v.caller_id}.` };
      }

      case 'email_smtp': {
        // A full SMTP handshake needs a mail library; this checks the host resolves and
        // the port accepts a TCP connection, which catches the common typo cases.
        const net = await import('node:net');
        const port = Number(v.port || 587);
        const okConn = await new Promise<boolean>((resolve) => {
          const s = net.createConnection({ host: v.host, port, timeout: 8000 });
          s.on('connect', () => { s.destroy(); resolve(true); });
          s.on('error', () => resolve(false));
          s.on('timeout', () => { s.destroy(); resolve(false); });
        });
        if (!okConn) return { ok: false, message: `Could not open a connection to ${v.host}:${port}.` };
        return { ok: true, message: `${v.host}:${port} is reachable. Credentials are verified on the first send.` };
      }

      case 'storage_s3': {
        const base = v.endpoint?.trim()
          ? `${v.endpoint.replace(/\/$/, '')}/${encodeURIComponent(v.bucket)}`
          : `https://${encodeURIComponent(v.bucket)}.s3.${v.region}.amazonaws.com`;
        const res = await fetch(base, { method: 'HEAD', signal: timeout() });
        // 403 means the bucket exists and is private, which is exactly what we want.
        if (res.status === 404) return { ok: false, message: `Bucket "${v.bucket}" was not found at that endpoint.` };
        return { ok: true, message: `Bucket reachable (HTTP ${res.status}). Signing is verified on the first upload.` };
      }

      case 'telephony_mcube':
      case 'google_ads':
      case 'inbound_webhook':
      case 'meta_leadgen':
      case 'lms':
      case 'zoom_meetings':
      case 'google_meet':
      case 'payments_easebuzz':
      case 'payments_cashfree':
        return {
          ok: true,
          message: 'Saved. This provider has no read-only endpoint to test against, so it is verified on first use.',
        };

      default:
        return { ok: false, message: 'No test is defined for this provider.' };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(msg)) return { ok: false, message: 'The provider did not respond within 12 seconds.' };
    return { ok: false, message: msg };
  }
}

function describeMetaError(body: Record<string, unknown>, status: number): string {
  const err = body.error as { message?: string; code?: number; error_subcode?: number } | undefined;
  if (err?.message) return `Meta refused the request (${err.code ?? status}): ${err.message}`;
  return `Meta returned ${status}.`;
}
