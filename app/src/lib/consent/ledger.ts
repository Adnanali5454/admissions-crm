/**
 * The consent ledger — who agreed to what, when, on which wording, and whether they
 * have since taken it back.
 *
 * The product this replaced had no consent box on its enquiry form and none on its
 * manual-add form, so nothing it held could show a lead had agreed to anything. DPDP
 * makes that a legal exposure, and WhatsApp, calling and conversion sharing each need
 * their own evidence. Every capture path writes here; every send and every outward
 * data share asks here first.
 *
 * The ledger is append-only in spirit: a withdrawal is a new row, not an edit, so the
 * history of what was true on a given day can be reconstructed.
 */
import { pool } from '@/db/client';

export const CONSENT_PURPOSES = [
  'calling', 'whatsapp', 'sms', 'email_marketing', 'capi_meta_sharing',
  'nbfc_data_sharing', 'call_recording', 'reactivation',
] as const;
export type ConsentPurpose = typeof CONSENT_PURPOSES[number];

export const CAPTURE_CHANNELS = [
  'meta_form', 'web_form', 'call_verbal', 'whatsapp_optin', 'sms_optin',
  'walk_in_paper', 'import_asserted', 'manual_add',
] as const;
export type CaptureChannel = typeof CAPTURE_CHANNELS[number];

/** The wording a form shows. Bump the version when it changes so old consents keep their text. */
export const NOTICE_VERSION = 'v1';

/** The channels a send can go out on, mapped to the purpose that has to be on file. */
export const CHANNEL_PURPOSE: Record<string, ConsentPurpose> = {
  whatsapp: 'whatsapp', sms: 'sms', email: 'email_marketing', call: 'calling',
};

interface Q { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

export async function recordConsent(i: {
  organizationId: string; leadId: string; purposes: ConsentPurpose[]; channel: CaptureChannel;
  status?: 'given' | 'withdrawn' | 'not_required' | 'unknown_legacy';
  noticeVersion?: string; evidenceRef?: string | null; givenBy?: 'self' | 'guardian';
  recordedById?: string | null; db?: Q;
}): Promise<void> {
  const db = i.db ?? pool;
  const status = i.status ?? 'given';
  for (const purpose of i.purposes) {
    await db.query(
      `INSERT INTO consent_records (organization_id, lead_id, purpose, status, given_at, withdrawn_at,
                                    capture_channel, notice_version, evidence_ref, given_by, recorded_by_id)
       VALUES ($1,$2,$3,$4, CASE WHEN $4='given' THEN now() END, CASE WHEN $4='withdrawn' THEN now() END,
               $5,$6,$7,$8,$9)`,
      [i.organizationId, i.leadId, purpose, status, i.channel, i.noticeVersion ?? NOTICE_VERSION,
        i.evidenceRef ?? null, i.givenBy ?? 'self', i.recordedById ?? null]);
  }
}

/** The latest word on each purpose for a lead. */
export async function consentState(leadId: string, organizationId: string, db: Q = pool):
  Promise<Record<string, { status: string; at: Date | null; channel: string; notice: string }>> {
  const rows = (await db.query(
    `SELECT DISTINCT ON (purpose) purpose, status, coalesce(withdrawn_at, given_at, created_at) AS at,
            capture_channel, notice_version
       FROM consent_records WHERE lead_id=$1 AND organization_id=$2
      ORDER BY purpose, created_at DESC`, [leadId, organizationId])).rows;
  const out: Record<string, { status: string; at: Date | null; channel: string; notice: string }> = {};
  for (const r of rows) out[r.purpose] = { status: r.status, at: r.at, channel: r.capture_channel, notice: r.notice_version };
  return out;
}

export type ConsentVerdict = { ok: true } | { ok: false; code: string; message: string };

/**
 * May this lead be contacted on this channel / have its data shared for this purpose?
 *
 * Withdrawn always blocks. A minor is blocked from anything that is marketing or
 * sharing with an ad platform. Legacy leads with no basis on record are allowed for
 * ordinary service contact — blocking every migrated lead on day one would stop the
 * floor — but are refused for reactivation and conversion sharing until a basis is set.
 */
export async function consentVerdict(
  leadId: string, organizationId: string, purpose: ConsentPurpose, db: Q = pool,
): Promise<ConsentVerdict> {
  const lead = (await db.query(
    `SELECT is_minor, date_of_birth FROM leads WHERE id=$1 AND organization_id=$2`, [leadId, organizationId])).rows[0];
  const state = (await consentState(leadId, organizationId, db))[purpose];
  if (state?.status === 'withdrawn') {
    return { ok: false, code: 'consent_withdrawn', message: `This person withdrew consent for ${purpose.replace(/_/g, ' ')}.` };
  }
  const marketing = purpose === 'capi_meta_sharing' || purpose === 'reactivation' || purpose === 'email_marketing';
  if (lead?.is_minor && marketing) {
    return { ok: false, code: 'minor', message: 'This lead is under 18: no remarketing or conversion sharing without a guardian\'s consent.' };
  }
  if ((purpose === 'capi_meta_sharing' || purpose === 'reactivation') && (!state || state.status === 'unknown_legacy')) {
    return { ok: false, code: 'no_basis', message: `No consent for ${purpose.replace(/_/g, ' ')} is on record yet.` };
  }
  return { ok: true };
}

/** Under 18 at today's date, from an ISO date string. */
export function isMinorOn(dob: string | null | undefined, today: Date = new Date()): boolean {
  if (!dob) return false;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return false;
  const eighteen = new Date(d); eighteen.setFullYear(d.getFullYear() + 18);
  return eighteen > today;
}

export async function setDateOfBirth(organizationId: string, leadId: string, dob: string | null): Promise<void> {
  await pool.query(
    `UPDATE leads SET date_of_birth=$3, is_minor=$4, updated_at=now() WHERE id=$1 AND organization_id=$2`,
    [leadId, organizationId, dob, isMinorOn(dob)]);
}
