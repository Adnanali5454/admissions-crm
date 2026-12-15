'use server';

import { redirect } from 'next/navigation';
import { cookies, headers } from 'next/headers';
import { createSession } from '@/lib/auth/session';
import { issueOtp, verifyOtp, OTP_TTL_MIN } from '@/lib/auth/otp';

const PENDING = 'crm_otp_email';

const go = (error: string): never => redirect('/login?error=' + encodeURIComponent(error));
async function clientIp() {
  return ((await headers()).get('x-forwarded-for') ?? '').split(',')[0].trim() || null;
}
async function remember(email: string) {
  (await cookies()).set(PENDING, email, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: OTP_TTL_MIN * 60,
    secure: (process.env.APP_URL ?? '').startsWith('https://'),
  });
}

/** Step 1: ask for a code. The address goes in a short-lived cookie, not the URL. */
export async function requestOtp(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const r = await issueOtp(email, await clientIp());
  if (!r.ok) return go(r.error);
  await remember(email);
  redirect('/login');
}

export async function resendOtp() {
  const email = (await cookies()).get(PENDING)?.value;
  if (!email) redirect('/login');
  const r = await issueOtp(email!, await clientIp());
  if (!r.ok) return go(r.error);
  redirect('/login?sent=1');
}

export async function useAnotherEmail() {
  (await cookies()).delete(PENDING);
  redirect('/login');
}

/** Step 2: check the code and open a session. */
export async function verifyCode(formData: FormData) {
  const email = (await cookies()).get(PENDING)?.value;
  if (!email) redirect('/login');
  const r = await verifyOtp(email!, String(formData.get('code') ?? ''), await clientIp());
  if (!r.ok) return go(r.error);
  const h = await headers();
  await createSession(r.userId, r.organizationId, {
    ip: h.get('x-forwarded-for') ?? undefined, userAgent: h.get('user-agent') ?? undefined,
  });
  (await cookies()).delete(PENDING);
  redirect('/leads');
}
