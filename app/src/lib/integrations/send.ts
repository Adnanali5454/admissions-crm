/**
 * Outbound sends.
 *
 * Each function takes the job payload, finds the organization's configured provider,
 * and either sends or reports precisely why it could not. Nothing here pretends to
 * succeed: a missing provider throws, so the job stays queued and retries once the
 * credentials are saved rather than being marked done and quietly lost.
 */
import { credentialsForJob, credentialsFor, type Credentials } from './store';

export class NotConfigured extends Error {
  constructor(what: string) {
    super(`${what} is not connected yet. Save the credentials in Admin → Integrations; this job stays queued.`);
    this.name = 'NotConfigured';
  }
}

export async function sendWhatsapp(organizationId: string, to: string, body: string): Promise<string> {
  const c = await credentialsForJob(organizationId, 'send_whatsapp');
  if (!c) throw new NotConfigured('WhatsApp');
  const v = c.all;
  const res = await fetch(
    `https://graph.facebook.com/${v.api_version || 'v21.0'}/${encodeURIComponent(v.phone_number_id)}/messages`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${v.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WhatsApp refused the message: ${JSON.stringify(out).slice(0, 300)}`);
  return (out as { messages?: { id: string }[] }).messages?.[0]?.id ?? 'sent';
}

export async function sendSms(organizationId: string, to: string, body: string): Promise<string> {
  const c = await credentialsForJob(organizationId, 'send_sms');
  if (!c) throw new NotConfigured('SMS');
  const v = c.all;
  const res = await fetch('https://api.msg91.com/api/v5/flow/', {
    method: 'POST',
    headers: { authkey: v.auth_key, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: v.sender_id,
      short_url: '0',
      recipients: [{ mobiles: to.replace(/\D/g, ''), message: body }],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`MSG91 refused the message: ${JSON.stringify(out).slice(0, 300)}`);
  return (out as { request_id?: string }).request_id ?? 'sent';
}

export async function sendEmail(
  organizationId: string, to: string, subject: string, body: string,
): Promise<string> {
  const c = await credentialsForJob(organizationId, 'send_email');
  if (!c) throw new NotConfigured('Email');
  const v = c.all;

  // nodemailer is optional: without it the job stays queued rather than being dropped.
  let nodemailer: typeof import('nodemailer');
  try {
    nodemailer = await import('nodemailer');
  } catch {
    throw new Error('The nodemailer package is not installed, so SMTP sending is unavailable. Run: npm i nodemailer');
  }
  const transport = nodemailer.createTransport({
    host: v.host,
    port: Number(v.port || 587),
    secure: v.secure === 'tls',
    requireTLS: v.secure === 'starttls',
    auth: { user: v.username, pass: v.password },
  });
  const info = await transport.sendMail({
    from: v.from_name ? `"${v.from_name}" <${v.from_email}>` : v.from_email,
    replyTo: v.reply_to || undefined,
    to, subject, text: body,
  });
  return info.messageId;
}

/** Tell Meta a lead converted, so its optimisation stops bidding for leads that never do. */
export async function sendMetaConversion(
  organizationId: string, eventName: string, lead: { email?: string | null; phone?: string | null; leadgenId?: string | null },
): Promise<string> {
  const c = await credentialsFor(organizationId, 'meta_capi');
  if (!c) throw new NotConfigured('Meta Conversions API');
  const v = c.all;
  const { createHash } = await import('node:crypto');
  const hash = (s: string) => createHash('sha256').update(s.trim().toLowerCase()).digest('hex');

  const user: Record<string, string[]> = {};
  if (lead.email) user.em = [hash(lead.email)];
  if (lead.phone) user.ph = [hash(lead.phone.replace(/\D/g, ''))];
  if (!Object.keys(user).length && !lead.leadgenId) throw new Error('The lead has neither an email, a phone number nor a Meta lead id to match on.');

  const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(v.pixel_id)}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      access_token: v.access_token,
      ...(v.test_event_code ? { test_event_code: v.test_event_code } : {}),
      data: [{
        event_name: eventName,
        event_time: Math.floor(Date.now() / 1000),
        // Conversion Leads: a CRM event carrying the lead id is what lets Meta optimise toward
        // leads that convert rather than leads that merely arrive.
        action_source: lead.leadgenId ? 'crm' : 'system_generated',
        ...(lead.leadgenId ? { custom_data: { lead_event_source: 'Admissions CRM', event_source: 'crm' } } : {}),
        user_data: lead.leadgenId ? { ...user, lead_id: Number(lead.leadgenId) } : user,
      }],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Meta refused the event: ${JSON.stringify(out).slice(0, 300)}`);
  return `events_received=${(out as { events_received?: number }).events_received ?? 0}`;
}

export async function createPaymentLink(
  organizationId: string, amount: string, description: string,
  customer: { name?: string | null; email?: string | null; phone?: string | null },
): Promise<{ url: string; ref: string }> {
  const c = await credentialsForJob(organizationId, 'payment_link');
  if (!c) throw new NotConfigured('A payment gateway');
  const v = c.all;

  if (c.provider.key === 'payments_razorpay') {
    const auth = Buffer.from(`${v.key_id}:${v.key_secret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST',
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: Math.round(Number(amount) * 100), currency: 'INR', description,
        customer: { name: customer.name ?? undefined, email: customer.email ?? undefined, contact: customer.phone ?? undefined },
        notify: { sms: false, email: false },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const out = await res.json().catch(() => ({})) as { short_url?: string; id?: string };
    if (!res.ok || !out.short_url) throw new Error(`Razorpay refused the link: ${JSON.stringify(out).slice(0, 300)}`);
    return { url: out.short_url, ref: out.id ?? '' };
  }

  if (c.provider.key === 'payments_cashfree') {
    const base = v.env === 'prod' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
    const linkId = `bl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const res = await fetch(`${base}/links`, {
      method: 'POST',
      headers: { 'x-client-id': v.client_id, 'x-client-secret': v.client_secret, 'x-api-version': '2023-08-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        link_id: linkId, link_amount: Number(amount), link_currency: 'INR', link_purpose: description.slice(0, 500),
        customer_details: { customer_name: customer.name ?? undefined, customer_email: customer.email ?? undefined, customer_phone: (customer.phone ?? '').replace(/\D/g, '').slice(-10) || undefined },
        link_expiry_time: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const out = await res.json().catch(() => ({})) as { link_url?: string; link_id?: string };
    if (!res.ok || !out.link_url) throw new Error(`Cashfree refused the link: ${JSON.stringify(out).slice(0, 300)}`);
    return { url: out.link_url, ref: out.link_id ?? linkId };
  }

  if (c.provider.key === 'payments_easebuzz') {
    const { createHash } = await import('node:crypto');
    const txnid = `BC${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
    const first = (customer.name ?? 'Applicant').split(' ')[0];
    const amt = Number(amount).toFixed(2);
    const email = customer.email ?? 'noreply@example.com';
    const hash = createHash('sha512').update(`${v.key}|${txnid}|${amt}|${description}|${first}|${email}|||||||||||${v.salt}`).digest('hex');
    const base = v.env === 'prod' ? 'https://pay.easebuzz.in' : 'https://testpay.easebuzz.in';
    const res = await fetch(`${base}/payment/initiateLink`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        key: v.key, txnid, amount: amt, productinfo: description, firstname: first, email,
        phone: (customer.phone ?? '').replace(/\D/g, '').slice(-10), hash,
        surl: v.surl || 'https://example.com/paid', furl: v.furl || 'https://example.com/failed',
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const out = await res.json().catch(() => ({})) as { status?: number; data?: string };
    if (!res.ok || out.status !== 1 || !out.data) throw new Error(`Easebuzz refused the link: ${JSON.stringify(out).slice(0, 300)}`);
    return { url: `${base}/pay/${out.data}`, ref: txnid };
  }

  const res = await fetch('https://api.stripe.com/v1/payment_links', {
    method: 'POST',
    headers: { authorization: `Bearer ${v.secret_key}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'inr',
      'line_items[0][price_data][unit_amount]': String(Math.round(Number(amount) * 100)),
      'line_items[0][price_data][product_data][name]': description.slice(0, 200),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const out = await res.json().catch(() => ({})) as { url?: string; id?: string };
  if (!res.ok || !out.url) throw new Error(`Stripe refused the link: ${JSON.stringify(out).slice(0, 300)}`);
  return { url: out.url, ref: out.id ?? '' };
}

export type { Credentials };

/**
 * Add one lead to an ad platform's custom audience.
 *
 * The identifiers are hashed here, inside the process, and the plaintext never
 * leaves it. That matters more on this path than on any other: a bulk audience
 * push is the one operation in a CRM that hands a third party a list of every
 * applicant's contact details at once, and all three platforms accept hashed
 * identifiers, so sending plaintext would be a choice rather than a necessity.
 *
 * Platform differences are confined to the request builder below. Meta wants
 * `schema` + `data` rows, Google wants a user-list job, Snapchat wants a segment
 * user POST — but all three take the same SHA-256 of a normalised value, so the
 * normalisation lives once, here, where it can be got right once.
 */
export async function addToAudience(
  organizationId: string,
  platform: 'meta' | 'google' | 'snapchat',
  audience: string,
  lead: { email?: string | null; phone?: string | null },
): Promise<string> {
  const provider = platform === 'meta' ? 'meta_audiences'
    : platform === 'google' ? 'google_ads' : 'snapchat_ads';
  const label = platform === 'meta' ? 'Meta Custom Audiences'
    : platform === 'google' ? 'Google Ads' : 'Snapchat Ads';
  const c = await credentialsFor(organizationId, provider);
  if (!c) throw new NotConfigured(label);
  const v = c.all;

  const { createHash } = await import('node:crypto');
  const hash = (s: string) => createHash('sha256').update(s.trim().toLowerCase()).digest('hex');
  const em = lead.email ? hash(lead.email) : null;
  // E.164 without the plus, which is what all three expect before hashing.
  const ph = lead.phone ? hash(lead.phone.replace(/\D/g, '')) : null;
  if (!em && !ph) throw new Error('The lead has neither an email nor a phone number to match on.');

  if (platform === 'meta') {
    const schema = [em ? 'EMAIL' : null, ph ? 'PHONE' : null].filter(Boolean) as string[];
    const row = [em, ph].filter(Boolean) as string[];
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(audience)}/users`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          access_token: v.access_token,
          payload: { schema, data: [row] },
        }),
        signal: AbortSignal.timeout(20_000),
      });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Meta refused the audience add: ${JSON.stringify(out).slice(0, 300)}`);
    return `num_received=${(out as { num_received?: number }).num_received ?? 1}`;
  }

  if (platform === 'snapchat') {
    const res = await fetch(
      `https://adsapi.snapchat.com/v1/segments/${encodeURIComponent(audience)}/users`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${v.access_token}`,
        },
        body: JSON.stringify({
          users: [{ schema: [em ? 'EMAIL_SHA256' : 'PHONE_SHA256'], data: [[em ?? ph]] }],
        }),
        signal: AbortSignal.timeout(20_000),
      });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Snapchat refused the audience add: ${JSON.stringify(out).slice(0, 300)}`);
    return 'accepted';
  }

  // Google Ads: customer-match members are added through an offline user-data job.
  const res = await fetch(
    `https://googleads.googleapis.com/v18/customers/${encodeURIComponent(String(v.customer_id).replace(/-/g, ''))}/offlineUserDataJobs:addOperations`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${v.refresh_token}`,
        'developer-token': String(v.developer_token),
      },
      body: JSON.stringify({
        resourceName: audience,
        operations: [{ create: { userIdentifiers: [
          ...(em ? [{ hashedEmail: em }] : []),
          ...(ph ? [{ hashedPhoneNumber: ph }] : []),
        ] } }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Ads refused the audience add: ${JSON.stringify(out).slice(0, 300)}`);
  return 'accepted';
}

/**
 * Ask the configured voice agent to call one lead.
 *
 * The contact policy is enforced by the caller, before the job is created, and
 * the attempt is recorded on the lead's timeline by the worker afterwards — so an
 * AI call counts against the cap exactly like a human one. The alternative is a
 * dialler that is invisible to governance, which is the same failure the old
 * system had with automation, at machine speed.
 */
export async function placeAgentCall(
  organizationId: string, script: string, lead: { phone?: string | null },
): Promise<string> {
  const c = await credentialsFor(organizationId, 'ai_voice_agent');
  if (!c) throw new NotConfigured('AI voice agent');
  const v = c.all;
  if (!lead.phone) throw new Error('The lead has no phone number to call.');

  const base = String(v.base_url).replace(/\/+$/, '');
  const res = await fetch(`${base}/calls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${v.api_key}` },
    body: JSON.stringify({
      agent_id: v.agent_id,
      to: lead.phone,
      ...(v.caller_id ? { from: v.caller_id } : {}),
      metadata: { script },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`The voice agent refused the call: ${JSON.stringify(out).slice(0, 300)}`);
  return String((out as { id?: string }).id ?? 'queued');
}
