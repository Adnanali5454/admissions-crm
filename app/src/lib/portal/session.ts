/**
 * Applicant sign-in.
 *
 * Passwordless, and deliberately so. An admissions portal that stores a password
 * is an admissions portal that eventually leaks one, and the applicant has
 * nothing to gain from another credential to forget. They already proved they
 * hold the email address or the phone number when they enquired; they prove it
 * again with a one-time code.
 *
 * The parts that make that safe rather than merely convenient:
 *
 * The code is **hashed**, so the database never holds anything that can be used
 * to sign in. It is **single-use** and **attempt-limited**, because a six-digit
 * code you may guess a thousand times is a three-digit code. Requesting a code
 * for an address that does not exist **says exactly the same thing** as
 * requesting one for an address that does, or the sign-in page becomes a way to
 * ask whether a given person applied here. And a code is sent to the address
 * **already on the record**, never to one typed into the form, so possession of
 * an email address is what is being proved rather than knowledge of one.
 */
import { phoneKey } from '@/lib/phone';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { pool } from '@/db/client';

export const COOKIE = 'crm_portal';
const TTL_HOURS = 12;
const OTP_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
/** Codes one person may request in an hour, before they are told to wait. */
export const REQUEST_LIMIT = 5;

const hash = (code: string) => createHash('sha256').update(code).digest('hex');

export interface PortalPrincipal {
  leadId: string;
  organizationId: string;
  firstName: string | null;
  lastName: string | null;
  reference: string;
  email: string | null;
  phone: string | null;
}

/** Find the lead behind a typed email or phone, without saying whether one was found. */
export async function findApplicant(contact: string): Promise<{ id: string; organizationId: string; email: string | null; phone: string | null } | null> {
  const v = contact.trim();
  if (!v) return null;
  // The applicant types the number however they like; leads are stored canonically. Match on the last ten digits, as every other path does.
  const key = phoneKey(v);
  const row = (await pool.query(
    `SELECT id, organization_id AS "organizationId", email, phone
       FROM leads
      WHERE deleted_at IS NULL
        AND ( lower(email) = lower($1)
              OR ($2 <> '' AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2) )
      ORDER BY created_at LIMIT 1`, [v, key])).rows[0];
  return row ?? null;
}

/**
 * Issue a code.
 *
 * Returns the code so the caller can send it through the organisation's own
 * messaging path — it is never written anywhere in the clear, including here.
 */
export async function issueOtp(
  lead: { id: string; organizationId: string; email: string | null; phone: string | null },
): Promise<{ code: string; channel: 'email' | 'sms' } | null> {
  const recent = Number((await pool.query(
    `SELECT count(*)::int AS n FROM portal_otps
      WHERE lead_id=$1 AND created_at > now() - interval '1 hour'`, [lead.id])).rows[0].n);
  if (recent >= REQUEST_LIMIT) return null;

  // Not Math.random. A predictable code is not a code.
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const channel: 'email' | 'sms' = lead.email ? 'email' : 'sms';

  // Any code still outstanding is retired, so the most recent request is the only
  // one that works — otherwise asking again quietly widens the guessing surface.
  await pool.query(
    `UPDATE portal_otps SET consumed_at = now()
      WHERE lead_id=$1 AND consumed_at IS NULL`, [lead.id]);
  await pool.query(
    `INSERT INTO portal_otps (organization_id, lead_id, code_hash, channel, expires_at)
     VALUES ($1,$2,$3,$4, now() + interval '${OTP_TTL_MINUTES} minutes')`,
    [lead.organizationId, lead.id, hash(code), channel]);

  return { code, channel };
}

export type VerifyResult =
  | { ok: true; leadId: string }
  | { ok: false; reason: 'no_code' | 'expired' | 'wrong' | 'too_many' };

export async function verifyOtp(leadId: string, code: string): Promise<VerifyResult> {
  const row = (await pool.query(
    `SELECT id, code_hash, attempts, expires_at FROM portal_otps
      WHERE lead_id=$1 AND consumed_at IS NULL
      ORDER BY created_at DESC LIMIT 1`, [leadId])).rows[0];
  if (!row) return { ok: false, reason: 'no_code' };
  if (new Date(row.expires_at as string) < new Date()) return { ok: false, reason: 'expired' };
  if (Number(row.attempts) >= MAX_ATTEMPTS) return { ok: false, reason: 'too_many' };

  const a = Buffer.from(hash(code.trim()));
  const b = Buffer.from(row.code_hash as string);
  const match = a.length === b.length && timingSafeEqual(a, b);

  if (!match) {
    await pool.query(`UPDATE portal_otps SET attempts = attempts + 1 WHERE id=$1`, [row.id]);
    const left = MAX_ATTEMPTS - Number(row.attempts) - 1;
    return { ok: false, reason: left <= 0 ? 'too_many' : 'wrong' };
  }

  // Consumed in the same statement that accepts it, so a code cannot be spent twice
  // by two requests arriving together.
  const spent = (await pool.query(
    `UPDATE portal_otps SET consumed_at = now()
      WHERE id=$1 AND consumed_at IS NULL RETURNING id`, [row.id])).rows[0];
  if (!spent) return { ok: false, reason: 'wrong' };
  return { ok: true, leadId };
}

export async function startPortalSession(lead: { id: string; organizationId: string }): Promise<void> {
  const id = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO portal_sessions (id, organization_id, lead_id, expires_at)
     VALUES ($1,$2,$3, now() + interval '${TTL_HOURS} hours')`,
    [id, lead.organizationId, lead.id]);
  const jar = await cookies();
  jar.set(COOKIE, id, {
    httpOnly: true, sameSite: 'lax', path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: TTL_HOURS * 3600,
  });
}

export async function endPortalSession(): Promise<void> {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (id) await pool.query(`DELETE FROM portal_sessions WHERE id=$1`, [id]);
  jar.delete(COOKIE);
}

/** Who is signed in, or null. Expired sessions read as signed out. */
export async function portalPrincipal(): Promise<PortalPrincipal | null> {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (!id) return null;
  const row = (await pool.query(
    `SELECT l.id AS "leadId", l.organization_id AS "organizationId",
            l.first_name AS "firstName", l.last_name AS "lastName",
            l.reference, l.email, l.phone
       FROM portal_sessions s
       JOIN leads l ON l.id = s.lead_id
      WHERE s.id=$1 AND s.expires_at > now() AND l.deleted_at IS NULL`, [id])).rows[0];
  return row ?? null;
}

/** Portal appearance and what it is allowed to show. */
export async function portalSettings(organizationId: string): Promise<Record<string, unknown> & { enabled: boolean }> {
  const row = (await pool.query(
    `SELECT name, portal_settings AS s FROM organizations WHERE id=$1`, [organizationId])).rows[0];
  const s = (row?.s ?? {}) as Record<string, unknown>;
  return {
    ...s,
    enabled: s.enabled === true,
    displayName: (s.displayName as string) || (row?.name as string) || 'Admissions',
  };
}
