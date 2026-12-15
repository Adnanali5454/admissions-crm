/**
 * What time it is where the lead is.
 *
 * Quiet hours are the one governance rule that depends on a clock, and three
 * call sites were reading the *server's* clock — `new Date().getHours()` — to
 * decide it. On a machine in UTC that is not a small drift: with a 9:00–21:00
 * policy and an organisation in IST, every message before 14:30 local was
 * refused as "outside contact hours" and everything up to 02:30 local was
 * allowed. Exactly backwards, and invisible in development on a machine whose
 * timezone happens to match.
 *
 * It surfaced because the dunning suite started failing at 06:23 UTC — 11:53 in
 * Kolkata, the middle of a working morning — with every rung refused for being
 * out of hours.
 *
 * So the hour comes from the organisation's own timezone, which the schema has
 * carried from the beginning and nothing was reading. One helper, so the next
 * call site cannot get it wrong differently.
 */
import { pool } from '@/db/client';

/**
 * Timezones change roughly never, and this is consulted on every send and on
 * every render of a lead. A short-lived cache keeps that from being a query each
 * time without making a change require a restart.
 */
const cache = new Map<string, { tz: string; at: number }>();
const TTL_MS = 5 * 60 * 1000;

export async function timezoneFor(organizationId: string): Promise<string> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.tz;
  const r = (await pool.query(
    `SELECT timezone FROM organizations WHERE id = $1`, [organizationId])).rows[0];
  // An organisation row that has gone missing is not a reason to refuse a message;
  // the caller has bigger problems and a sensible default is better than a throw.
  const tz = (r?.timezone as string) || 'Asia/Kolkata';
  cache.set(organizationId, { tz, at: Date.now() });
  return tz;
}

/**
 * The hour, 0–23, in a named timezone.
 *
 * The modulo is not decoration: `en-GB` with `hour12: false` renders midnight as
 * "24", so an unnormalised value would compare as greater than every evening
 * cut-off and pass a "before 21:00" test at one in the morning.
 */
export function hourIn(tz: string, now: Date = new Date()): number {
  const read = (zone: string) => Number(new Intl.DateTimeFormat('en-GB', {
    hour: 'numeric', hour12: false, timeZone: zone,
  }).format(now)) % 24;
  try {
    return read(tz);
  } catch {
    // An unknown timezone string — someone typed it into the settings screen —
    // must not take sending down. Fall back rather than throwing inside a send.
    return read('Asia/Kolkata');
  }
}

/** The hour where this organisation is. The only thing most callers want. */
export async function localHourFor(organizationId: string, now: Date = new Date()): Promise<number> {
  return hourIn(await timezoneFor(organizationId), now);
}

/** For tests and for a settings screen that wants to say what it will do. */
export function clearTimezoneCache(): void { cache.clear(); }
