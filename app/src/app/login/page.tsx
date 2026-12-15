export const dynamic = 'force-dynamic';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { createSession, currentPrincipal } from '@/lib/auth/session';
import { cookies } from 'next/headers';
import { Note } from '@/components/ui';
import { OtpBoxes } from '@/components/OtpBoxes';
import { requestOtp, resendOtp, useAnotherEmail, verifyCode } from './actions';

export default async function LoginPage({
  searchParams,
}: { searchParams: Promise<{ error?: string; mode?: string; sent?: string }> }) {
  if (await currentPrincipal()) redirect('/leads');
  const { error, mode, sent } = await searchParams;
  // Password sign-in stays available for local work and the test suites; switch it off in production with PASSWORD_LOGIN=false.
  const passwordAllowed = process.env.PASSWORD_LOGIN !== 'false';
  const pending = (await cookies()).get('crm_otp_email')?.value;

  async function signIn(formData: FormData) {
    'use server';
    const email = String(formData.get('email') ?? '').trim().toLowerCase();
    const password = String(formData.get('password') ?? '');
    if (!email || !password) redirect('/login?error=Enter+an+email+and+password');

    // Rate limit and lockout: five failures for one address in fifteen minutes, or thirty
    // from one connection, and further attempts are refused until the window clears.
    const hh = await headers();
    const ipAddr = (hh.get('x-forwarded-for') ?? '').split(',')[0].trim() || null;
    const { pool: lp } = await import('@/db/client');
    const byEmail = Number((await lp.query(
      `SELECT count(*)::int AS n FROM login_attempts WHERE email=$1 AND success=false AND at > now() - interval '15 minutes'`,
      [email])).rows[0].n);
    const byIp = ipAddr ? Number((await lp.query(
      `SELECT count(*)::int AS n FROM login_attempts WHERE ip=$1 AND success=false AND at > now() - interval '15 minutes'`,
      [ipAddr])).rows[0].n) : 0;
    if (byEmail >= 5 || byIp >= 30) {
      redirect('/login?error=Too+many+attempts.+Wait+fifteen+minutes+and+try+again');
    }

    const [user] = await db.select().from(s.users).where(eq(s.users.email, email)).limit(1);
    const fail = async (): Promise<never> => {
      await lp.query(`INSERT INTO login_attempts (email, ip, success) VALUES ($1,$2,false)`, [email, ipAddr]);
      redirect('/login?error=Those+details+did+not+match');
    };
    if (!user || !user.passwordHash) await fail();

    const { verify } = await import('@node-rs/argon2');
    const ok = await verify(user!.passwordHash!, password).catch(() => false);
    if (!ok) await fail();
    await lp.query(`INSERT INTO login_attempts (email, ip, success) VALUES ($1,$2,true)`, [email, ipAddr]);

    const [m] = await db.select().from(s.memberships).where(eq(s.memberships.userId, user!.id)).limit(1);
    if (!m) redirect('/login?error=No+organization+access');

    const h = hh;
    await createSession(user!.id, m.organizationId, {
      ip: h.get('x-forwarded-for') ?? undefined,
      userAgent: h.get('user-agent') ?? undefined,
    });
    redirect('/leads');
  }

  return (
    <div className="login">
      <aside className="login-hero" aria-hidden="true">
        <div className="login-hero-inner">
          <span className="login-hero-kicker">SEE IT IN ACTION</span>
          <h2>Every enquiry, application and payment in one place.</h2>
          <ul>
            <li>Leads from every channel, assigned and followed up on time</li>
            <li>Applications, interviews and fees without spreadsheets</li>
            <li>One view of who to call next, and why</li>
          </ul>
        </div>
      </aside>
      <div className="login-pane">
      <div className="card">
        <div className="brandrow">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-128.png" alt="Logo" width={56} height={56} />
          <h1>Log into your account</h1>
        </div>
        {error ? <Note tone="danger">{error}</Note> : null}
        {sent ? <Note tone="info">A new code is on its way.</Note> : null}
        {passwordAllowed && mode === 'password' ? (
          <>
            <form action={signIn} className="form">
              <label>Email
                <input type="email" name="email" placeholder="you@example.com"
                  autoComplete="username" required autoFocus />
              </label>
              <label>Password
                <input type="password" name="password" placeholder="••••••••"
                  autoComplete="current-password" required />
              </label>
              <button className="btn p" type="submit" style={{ marginTop: 4, padding: '9px 12px' }}>Sign in</button>
            </form>
            <div className="login-links"><a href="/login">Use an email code instead</a></div>
          </>
        ) : pending ? (
          <>
            <p style={{ fontSize: 13, margin: '4px 0 8px', textAlign: 'center' }}>
              Authentication required<br />
              <span className="muted">A one time password (OTP) has been sent to <strong>{pending}</strong>. Please enter it below.</span>
            </p>
            <form action={verifyCode} id="otp-form" className="form">
              <OtpBoxes formId="otp-form" />
              <button className="btn p" type="submit" style={{ marginTop: 8, padding: '9px 12px' }}>Verify OTP</button>
            </form>
            <div className="login-links">
              <form action={resendOtp}><button type="submit">Resend OTP</button></form>
              <form action={useAnotherEmail}><button type="submit">Use a different email</button></form>
            </div>
          </>
        ) : (
          <>
            <form action={requestOtp} className="form">
              <label>Email
                <input type="email" name="email" placeholder="Enter your email id"
                  autoComplete="username" required autoFocus />
              </label>
              <button className="btn p" type="submit" style={{ marginTop: 4, padding: '9px 12px' }}>OTP via Email</button>
            </form>
            {passwordAllowed ? <div className="login-links"><a href="/login?mode=password">Sign in with a password</a></div> : null}
          </>
        )}
      </div>
      </div>
    </div>
  );
}
