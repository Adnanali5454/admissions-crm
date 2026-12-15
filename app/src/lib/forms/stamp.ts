import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * A signed render timestamp.
 *
 * The cheapest honest spam signal is time: a form submitted a few hundred
 * milliseconds after it rendered was not read by anyone. The timestamp has to be
 * signed, or a script simply posts one from an hour ago — and it is only ever used to
 * decide whether a submission looks automated, never to authorise anything.
 */
const KEY = () => process.env.SESSION_SECRET ?? 'development-only-form-stamp-key';

export function makeStamp(now: number = Date.now()): string {
  const value = String(now);
  const sig = createHmac('sha256', KEY()).update(value).digest('base64url').slice(0, 22);
  return `${value}.${sig}`;
}

/**
 * Milliseconds since the page was rendered, or null when the stamp is missing or
 * forged. Null means "cannot tell", and the caller treats that as acceptable rather
 * than as proof of a bot — a person with a stale tab should not be turned away.
 */
export function verifyStamp(stamp: string, now: number = Date.now()): number | null {
  const [value, sig] = stamp.split('.');
  if (!value || !sig) return null;
  const expected = createHmac('sha256', KEY()).update(value).digest('base64url').slice(0, 22);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const issued = Number(value);
  if (!Number.isFinite(issued)) return null;
  return now - issued;
}
