/**
 * The provider catalogue.
 *
 * Every integration the teardown found in the product we are replacing, with the
 * fields each one actually needs. This is the single definition: the admin screen
 * renders forms from it, the save action validates against it, and the worker reads
 * credentials through it. Adding a provider means adding an entry here and a send
 * implementation — never a new settings screen.
 */

export type FieldType = 'text' | 'secret' | 'select' | 'url' | 'number' | 'textarea';

export interface ProviderField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  options?: string[];
}

export interface Provider {
  key: string;
  name: string;
  group: 'Messaging' | 'Telephony' | 'Payments' | 'Advertising' | 'Storage' | 'Inbound';
  /** What stops working without it — shown on the card, so the cost of leaving it off is visible. */
  unlocks: string;
  docs?: string;
  fields: ProviderField[];
  /** Job kinds this provider serves, so the worker can find the right credentials. */
  serves?: string[];
}

export const PROVIDERS: Provider[] = [
  /* ── messaging ────────────────────────────────────────────────── */
  {
    key: 'whatsapp_meta',
    name: 'WhatsApp — Meta Cloud API',
    group: 'Messaging',
    unlocks: 'Sending WhatsApp messages and replying from the inbox. Queued messages send as soon as this is connected.',
    docs: 'https://developers.facebook.com/docs/whatsapp/cloud-api',
    serves: ['send_whatsapp'],
    fields: [
      { key: 'phone_number_id', label: 'Phone number ID', type: 'text', required: true, placeholder: '1234567890', help: 'From WhatsApp Manager → API Setup.' },
      { key: 'waba_id', label: 'WhatsApp Business Account ID', type: 'text', help: 'Needed to sync template approval status.' },
      { key: 'access_token', label: 'Permanent access token', type: 'secret', required: true, help: 'A System User token. Temporary tokens expire in 24 hours.' },
      { key: 'app_secret', label: 'App secret', type: 'secret', help: 'Used to verify inbound webhook signatures.' },
      { key: 'verify_token', label: 'Webhook verify token', type: 'secret', help: 'Any string. Paste the same value into Meta when subscribing the webhook.' },
      { key: 'api_version', label: 'Graph API version', type: 'text', placeholder: 'v21.0' },
    ],
  },
  {
    key: 'email_smtp',
    name: 'Email — SMTP',
    group: 'Messaging',
    unlocks: 'Sending email: templates, payment receipts, offer letters and automation steps.',
    serves: ['send_email'],
    fields: [
      { key: 'host', label: 'SMTP host', type: 'text', required: true, placeholder: 'smtp.provider.com' },
      { key: 'port', label: 'Port', type: 'number', required: true, placeholder: '587' },
      { key: 'secure', label: 'Encryption', type: 'select', options: ['starttls', 'tls', 'none'], required: true },
      { key: 'username', label: 'Username', type: 'text', required: true },
      { key: 'password', label: 'Password', type: 'secret', required: true },
      { key: 'from_email', label: 'From address', type: 'text', required: true, placeholder: 'admissions@yourdomain.com' },
      { key: 'from_name', label: 'From name', type: 'text', placeholder: 'Admissions Office' },
      { key: 'reply_to', label: 'Reply-to', type: 'text' },
    ],
  },
  {
    key: 'sms_msg91',
    name: 'SMS — MSG91 (India, DLT)',
    group: 'Messaging',
    unlocks: 'Sending SMS. Indian SMS is DLT-registered, so the sender ID and entity ID are mandatory, not optional.',
    serves: ['send_sms'],
    fields: [
      { key: 'auth_key', label: 'Auth key', type: 'secret', required: true },
      { key: 'sender_id', label: 'Sender ID', type: 'text', required: true, placeholder: 'ACADMY', help: 'Six characters, DLT-approved.' },
      { key: 'dlt_entity_id', label: 'DLT entity ID', type: 'text', required: true, help: 'Your principal entity ID from the DLT portal.' },
      { key: 'route', label: 'Route', type: 'select', options: ['transactional', 'promotional'], required: true },
      { key: 'country_code', label: 'Default country code', type: 'text', placeholder: '91' },
    ],
  },

  /* ── telephony ────────────────────────────────────────────────── */
  {
    key: 'telephony_exotel',
    name: 'Telephony — Exotel',
    group: 'Telephony',
    unlocks: 'Click-to-call from a lead, inbound call capture, and call recordings attached to the timeline.',
    serves: ['click_to_call'],
    fields: [
      { key: 'subdomain', label: 'Subdomain', type: 'text', required: true, placeholder: 'api.exotel.com' },
      { key: 'account_sid', label: 'Account SID', type: 'text', required: true },
      { key: 'api_key', label: 'API key', type: 'secret', required: true },
      { key: 'api_token', label: 'API token', type: 'secret', required: true },
      { key: 'caller_id', label: 'Caller ID (ExoPhone)', type: 'text', required: true, help: 'The number applicants see.' },
      { key: 'record_calls', label: 'Record calls', type: 'select', options: ['yes', 'no'] },
    ],
  },
  {
    key: 'telephony_knowlarity',
    name: 'Telephony — Knowlarity',
    group: 'Telephony',
    unlocks: 'Click-to-call over the C2C API and call logs pushed into the CRM. The provider this tenant actually had connected, with two DIDs.',
    serves: ['click_to_call'],
    fields: [
      { key: 'sr_number', label: 'SR number', type: 'text', required: true, help: 'The Knowlarity number calls are placed from.' },
      { key: 'api_key', label: 'API key', type: 'secret', required: true },
      { key: 'x_api_key', label: 'x-api-key', type: 'secret', required: true },
      { key: 'account_sid', label: 'Account SID', type: 'text', required: true },
    ],
  },
  {
    key: 'telephony_tata',
    name: 'Telephony — TATA Smartflo',
    group: 'Telephony',
    unlocks: 'Click-to-call and call events through Smartflo, token authenticated.',
    serves: ['click_to_call'],
    fields: [
      { key: 'access_token', label: 'Access token', type: 'secret', required: true },
      { key: 'caller_id', label: 'Caller ID', type: 'text', required: true },
    ],
  },
  {
    key: 'telephony_myoperator',
    name: 'Telephony — MyOperator',
    group: 'Telephony',
    unlocks: 'Outbound dialling campaigns and per-agent IVR mapping.',
    serves: ['click_to_call'],
    fields: [
      { key: 'company_id', label: 'Company ID', type: 'text', required: true },
      { key: 'api_token', label: 'API token', type: 'secret', required: true },
      { key: 'public_ivr', label: 'Public IVR id', type: 'text', help: 'Used to match a DID to an agent when the provider does not send one.' },
    ],
  },
  {
    key: 'telephony_mcube',
    name: 'Telephony — MCube',
    group: 'Telephony',
    unlocks: 'Click-to-call and DID mapping through MCube instead of Exotel.',
    serves: ['click_to_call'],
    fields: [
      { key: 'api_key', label: 'API key', type: 'secret', required: true },
      { key: 'caller_id', label: 'Caller ID', type: 'text', required: true },
      { key: 'webhook_secret', label: 'Webhook secret', type: 'secret', help: 'Verifies inbound call events.' },
    ],
  },

  /* ── payments ─────────────────────────────────────────────────── */
  {
    key: 'payments_razorpay',
    name: 'Payments — Razorpay',
    group: 'Payments',
    unlocks: 'Generating payment links, taking application and course fees online, and marking payments paid automatically.',
    serves: ['payment_link'],
    fields: [
      { key: 'key_id', label: 'Key ID', type: 'text', required: true, placeholder: 'rzp_live_…' },
      { key: 'key_secret', label: 'Key secret', type: 'secret', required: true },
      { key: 'webhook_secret', label: 'Webhook secret', type: 'secret', required: true, help: 'Verifies payment.captured callbacks.' },
      { key: 'mode', label: 'Mode', type: 'select', options: ['live', 'test'], required: true },
    ],
  },
  {
    key: 'payments_stripe',
    name: 'Payments — Stripe',
    group: 'Payments',
    unlocks: 'The same, for payments taken outside India.',
    serves: ['payment_link'],
    fields: [
      { key: 'publishable_key', label: 'Publishable key', type: 'text', required: true },
      { key: 'secret_key', label: 'Secret key', type: 'secret', required: true },
      { key: 'webhook_secret', label: 'Webhook signing secret', type: 'secret', required: true },
    ],
  },

  {
    key: 'payments_easebuzz',
    name: 'Payments — Easebuzz',
    group: 'Payments',
    unlocks: 'Payment links and online fee collection on Easebuzz, the gateway already in use.',
    serves: ['payment_link'],
    fields: [
      { key: 'key', label: 'Merchant key', type: 'text', required: true },
      { key: 'salt', label: 'Salt', type: 'secret', required: true },
      { key: 'webhook_secret', label: 'Webhook secret', type: 'secret', required: true, help: 'Sent by the gateway in the x-webhook-secret header.' },
      { key: 'env', label: 'Environment', type: 'select', options: ['prod', 'test'], required: true },
    ],
  },
  {
    key: 'payments_cashfree',
    name: 'Payments — Cashfree',
    group: 'Payments',
    unlocks: 'Payment links and online fee collection on Cashfree.',
    serves: ['payment_link'],
    fields: [
      { key: 'client_id', label: 'Client ID', type: 'text', required: true },
      { key: 'client_secret', label: 'Client secret', type: 'secret', required: true },
      { key: 'webhook_secret', label: 'Webhook secret', type: 'secret', required: true },
      { key: 'env', label: 'Environment', type: 'select', options: ['prod', 'sandbox'], required: true },
    ],
  },

  /* ── advertising ──────────────────────────────────────────────── */
  {
    key: 'meta_leadgen',
    name: 'Meta Lead Ads (direct)',
    group: 'Advertising',
    unlocks: 'Leads from Meta lead forms arriving in seconds with campaign, ad set, ad and form attached, and the lead id that conversion events need.',
    fields: [
      { key: 'page_access_token', label: 'Page access token', type: 'secret', required: true, help: 'A long-lived Page token with leads_retrieval.' },
      { key: 'app_secret', label: 'App secret', type: 'secret', required: true, help: 'Verifies the signature on every delivery.' },
      { key: 'verify_token', label: 'Webhook verify token', type: 'secret', required: true },
      { key: 'default_channel_group', label: 'Default channel group id', type: 'text', help: 'Attribution applied to leads from this Page.' },
      { key: 'api_version', label: 'Graph API version', type: 'text', placeholder: 'v21.0' },
    ],
  },
  {
    key: 'lms',
    name: 'LMS (learner enrolment)',
    group: 'Inbound',
    unlocks: 'A lead that reaches Onboarded is created as a learner and enrolled in its cohort without anyone doing it by hand.',
    fields: [
      { key: 'api_url', label: 'LMS API base URL', type: 'url', required: true },
      { key: 'api_key', label: 'LMS API key', type: 'secret', required: true, help: 'Sent in a header, never in the URL.' },
    ],
  },
  {
    key: 'zoom_meetings',
    name: 'Zoom (counselling sessions)',
    group: 'Messaging',
    unlocks: 'Booking a counselling session creates a Zoom meeting and puts the link on the lead.',
    fields: [
      { key: 'account_id', label: 'Account ID', type: 'text', required: true },
      { key: 'client_id', label: 'Client ID', type: 'text', required: true },
      { key: 'client_secret', label: 'Client secret', type: 'secret', required: true },
    ],
  },
  {
    key: 'google_meet',
    name: 'Google Calendar / Meet',
    group: 'Messaging',
    unlocks: 'Booking a counselling session creates a Google Calendar event with a Meet link.',
    fields: [
      { key: 'client_id', label: 'OAuth client ID', type: 'text', required: true },
      { key: 'client_secret', label: 'OAuth client secret', type: 'secret', required: true },
      { key: 'refresh_token', label: 'Refresh token', type: 'secret', required: true },
      { key: 'calendar_id', label: 'Calendar ID', type: 'text', placeholder: 'primary' },
    ],
  },
  {
    key: 'meta_capi',
    name: 'Meta Conversions API',
    group: 'Advertising',
    unlocks: 'Telling Meta which leads actually enrolled, so its optimisation stops bidding for leads that never convert. The teardown called this the highest-return integration in the product.',
    serves: ['meta_capi'],
    fields: [
      { key: 'pixel_id', label: 'Pixel / dataset ID', type: 'text', required: true },
      { key: 'access_token', label: 'Conversions API access token', type: 'secret', required: true },
      { key: 'test_event_code', label: 'Test event code', type: 'text', help: 'Set while testing; clear it for live traffic.' },
    ],
  },
  {
    key: 'meta_audiences',
    name: 'Meta Custom Audiences',
    group: 'Advertising',
    unlocks: 'Pushing segments out as retargeting audiences, and suppressing enrolled students from ad spend.',
    serves: ['push_integration', 'retarget_audience'],
    fields: [
      { key: 'ad_account_id', label: 'Ad account ID', type: 'text', required: true, placeholder: 'act_…' },
      { key: 'access_token', label: 'Access token', type: 'secret', required: true },
    ],
  },
  {
    key: 'google_ads',
    name: 'Google Ads',
    group: 'Advertising',
    unlocks: 'Offline conversion upload and customer-match audiences.',
    serves: ['retarget_audience'],
    fields: [
      { key: 'customer_id', label: 'Customer ID', type: 'text', required: true, placeholder: '123-456-7890' },
      { key: 'developer_token', label: 'Developer token', type: 'secret', required: true },
      { key: 'client_id', label: 'OAuth client ID', type: 'text', required: true },
      { key: 'client_secret', label: 'OAuth client secret', type: 'secret', required: true },
      { key: 'refresh_token', label: 'Refresh token', type: 'secret', required: true },
    ],
  },

  {
    key: 'snapchat_ads',
    name: 'Snapchat Ads',
    group: 'Advertising',
    unlocks: 'Pushing segments out as Snapchat audiences. The third of the three retargeting destinations the old product supported, and the one most often forgotten when the other two are wired up.',
    serves: ['retarget_audience'],
    fields: [
      { key: 'ad_account_id', label: 'Ad account ID', type: 'text', required: true },
      { key: 'access_token', label: 'OAuth access token', type: 'secret', required: true },
      { key: 'refresh_token', label: 'Refresh token', type: 'secret', help: 'Snapchat access tokens are short-lived; without this the connection stops working in about half an hour.' },
    ],
  },

  /* ── outbound voice ───────────────────────────────────────────── */
  {
    key: 'ai_voice_agent',
    name: 'AI voice agent',
    group: 'Telephony',
    unlocks: 'Bulk outbound calling by an AI agent from a lead selection. Every call is checked against the same contact policy a counsellor is held to — an autonomous dialler exempt from the cap is how one lead collects six hundred attempts.',
    serves: ['ai_agent_call'],
    fields: [
      { key: 'base_url', label: 'API base URL', type: 'url', required: true, placeholder: 'https://api.provider.com' },
      { key: 'api_key', label: 'API key', type: 'secret', required: true },
      { key: 'agent_id', label: 'Agent / assistant ID', type: 'text', required: true },
      { key: 'caller_id', label: 'Caller ID', type: 'text', help: 'The number applicants see. Must be a number you are permitted to present.' },
    ],
  },

  /* ── storage ──────────────────────────────────────────────────── */
  {
    key: 'storage_s3',
    name: 'Object storage — S3 compatible',
    group: 'Storage',
    unlocks: 'Document upload on a lead or application. Files are served through short-lived signed URLs, never public links.',
    fields: [
      { key: 'endpoint', label: 'Endpoint', type: 'url', help: 'Leave blank for AWS S3. Set it for R2, Wasabi, MinIO.', placeholder: 'https://…r2.cloudflarestorage.com' },
      { key: 'region', label: 'Region', type: 'text', required: true, placeholder: 'ap-south-1' },
      { key: 'bucket', label: 'Bucket', type: 'text', required: true },
      { key: 'access_key_id', label: 'Access key ID', type: 'secret', required: true },
      { key: 'secret_access_key', label: 'Secret access key', type: 'secret', required: true },
      { key: 'public_base_url', label: 'Public base URL', type: 'url', help: 'Optional CDN in front of the bucket.' },
    ],
  },

  /* ── inbound ──────────────────────────────────────────────────── */
  {
    key: 'inbound_webhook',
    name: 'Inbound lead webhook',
    group: 'Inbound',
    unlocks: 'Accepting leads posted by a third party — a publisher, a landing page, an aggregator — attributed to a channel group you choose.',
    fields: [
      { key: 'signing_secret', label: 'Signing secret', type: 'secret', required: true, help: 'Generate one and give it to the sender. Requests without a matching signature are rejected.' },
      { key: 'default_channel_group', label: 'Default channel group', type: 'text', help: 'The attribution applied when the payload does not name one.' },
      { key: 'journey', label: 'Land leads in', type: 'select', options: ['raw', 'lead'], help: 'Raw sends them to triage first, which is usually what you want for a third-party feed.' },
    ],
  },
];

export const PROVIDER_BY_KEY = new Map(PROVIDERS.map((p) => [p.key, p]));
export const GROUPS = [...new Set(PROVIDERS.map((p) => p.group))];

/** Which provider serves a given job kind, in preference order. */
export function providersFor(jobKind: string): Provider[] {
  return PROVIDERS.filter((p) => p.serves?.includes(jobKind));
}
