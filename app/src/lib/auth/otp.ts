/**
 * Email one-time codes for sign-in.
 *
 * A code is six digits, lives ten minutes, is stored only as a keyed hash, and is burned after
 * five wrong guesses. Asking for a code never reveals whether an address has an account: an
 * unknown or suspended address gets the same reply and no email.
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { pool } from '@/db/client';
import { NotConfigured, sendEmail } from '@/lib/integrations/send';

export const OTP_TTL_MIN = 10;
const MAX_TRIES = 5;
const COOLDOWN_S = 30;
const secret = () => process.env.SESSION_SECRET ?? 'dev-secret-change-me';
const hashCode = (email: string, code: string) =>
  createHmac('sha256', secret()).update(`otp:${email}:${code}`).digest('hex');

export type Issue = { ok: true } | { ok: false; error: string };
export type Verified = { ok: true; userId: string; organizationId: string } | { ok: false; error: string };

/** Provider from Admin > Integrations first; SMTP_* environment variables cover the first sign-in, before anyone can open that screen. */
async function deliver(organizationId: string, to: string, subject: string, body: string): Promise<void> {
  try {
    await sendEmail(organizationId, to, subject, body);
    return;
  } catch (e) {
    if (!(e instanceof NotConfigured)) throw e;
  }
  const host = process.env.SMTP_HOST;
  if (host) {
    const nodemailer = await import('nodemailer');
    const port = Number(process.env.SMTP_PORT || 587);
    await nodemailer.createTransport({
      host, port, secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    }).sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text: body });
    return;
  }
  // Local development only: the code goes to the server log, never to the browser.
  if (process.env.OTP_DEV_ECHO === 'true' && !(process.env.APP_URL ?? '').startsWith('https://')) {
    console.log(`[otp] sign-in code for ${to}: ${body.match(/\b\d{6}\b/)?.[0]}`);
    return;
  }
  throw new NotConfigured('Email');
}

export async function issueOtp(rawEmail: string, ip: string | null): Promise<Issue> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Enter a valid email address' };

  const byEmail = (await pool.query(
    `SELECT count(*)::int AS n, max(created_at) AS last FROM login_otps WHERE email=$1 AND created_at > now() - interval '15 minutes'`, [email])).rows[0];
  const byIp = ip ? Number((await pool.query(
    `SELECT count(*)::int AS n FROM login_otps WHERE ip=$1 AND created_at > now() - interval '15 minutes'`, [ip])).rows[0].n) : 0;
  if (byEmail.last && Date.now() - new Date(byEmail.last).getTime() < COOLDOWN_S * 1000) {
    return { ok: false, error: `Wait ${COOLDOWN_S} seconds before asking for another code` };
  }
  if (Number(byEmail.n) >= 4 || byIp >= 30) return { ok: false, error: 'Too many codes requested. Wait fifteen minutes and try again' };

  const who = (await pool.query(
    `SELECT u.id, m.organization_id FROM users u JOIN user_org_memberships m ON m.user_id=u.id
      WHERE lower(u.email)=$1 AND m.state='active' AND NOT u.is_system
      ORDER BY m.joined_at LIMIT 1`, [email])).rows[0];
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const row = (await pool.query(
    `INSERT INTO login_otps (email, code_hash, ip, expires_at, consumed_at)
     VALUES ($1,$2,$3, now() + make_interval(mins => $4), $5) RETURNING id`,
    [email, hashCode(email, code), ip, OTP_TTL_MIN, who ? null : new Date()])).rows[0];
  if (!who) return { ok: true };

  try {
    await deliver(who.organization_id, email, 'Your Admissions CRM sign-in code',
      `Your Admissions CRM verification code is ${code}.\n\nIt expires in ${OTP_TTL_MIN} minutes. If you did not ask for it, you can ignore this email.`);
  } catch (e) {
    await pool.query(`DELETE FROM login_otps WHERE id=$1`, [row.id]);
    if (e instanceof NotConfigured) return { ok: false, error: 'Email sign-in is not set up yet. Ask an administrator to connect an email provider' };
    console.error('[otp] email send failed:', e);
    return { ok: false, error: 'We could not send the email. Try again in a minute' };
  }
  return { ok: true };
}

export async function verifyOtp(rawEmail: string, rawCode: string, ip: string | null): Promise<Verified> {
  const email = rawEmail.trim().toLowerCase();
  const code = rawCode.replace(/\D/g, '');
  const fail = async (error: string): Promise<Verified> => {
    await pool.query(`INSERT INTO login_attempts (email, ip, success) VALUES ($1,$2,false)`, [email, ip]);
    return { ok: false, error };
  };
  if (code.length !== 6) return { ok: false, error: 'Enter the 6 digit code' };

  const recent = Number((await pool.query(
    `SELECT count(*)::int AS n FROM login_attempts WHERE email=$1 AND success=false AND at > now() - interval '15 minutes'`, [email])).rows[0].n);
  if (recent >= 10) return { ok: false, error: 'Too many attempts. Wait fifteen minutes and try again' };

  const row = (await pool.query(
    `SELECT id, code_hash, attempts FROM login_otps
      WHERE email=$1 AND consumed_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1`, [email])).rows[0];
  if (!row) return fail('That code has expired. Request a new one');

  const want = Buffer.from(String(row.code_hash));
  const got = Buffer.from(hashCode(email, code));
  if (want.length !== got.length || !timingSafeEqual(want, got)) {
    const n = Number(row.attempts) + 1;
    await pool.query(`UPDATE login_otps SET attempts=$2::int, consumed_at=CASE WHEN $2::int>=$3::int THEN now() ELSE NULL END WHERE id=$1`, [row.id, n, MAX_TRIES]);
    return fail(n >= MAX_TRIES ? 'Too many wrong codes. Request a new one' : 'That code is not right');
  }
  // Single use: the update only succeeds for whoever consumes it first.
  const used = await pool.query(`UPDATE login_otps SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL`, [row.id]);
  if (!used.rowCount) return fail('That code has already been used');

  const who = (await pool.query(
    `SELECT u.id, m.organization_id FROM users u JOIN user_org_memberships m ON m.user_id=u.id
      WHERE lower(u.email)=$1 AND m.state='active' ORDER BY m.joined_at LIMIT 1`, [email])).rows[0];
  if (!who) return fail('No active access for this account');
  await pool.query(`UPDATE users SET email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1`, [who.id]);
  await pool.query(`INSERT INTO login_attempts (email, ip, success) VALUES ($1,$2,true)`, [email, ip]);
  return { ok: true, userId: who.id, organizationId: who.organization_id };
}
