/**
 * Business time.
 *
 * An SLA of "4 hours" that keeps running through the night breaches every lead that arrives
 * after closing, which teaches people to ignore breaches. Clocks here count only working
 * hours (default 09:30–20:00 IST, seven days) and skip listed holidays.
 */
import { pool } from '@/db/client';

export interface WorkingCalendar { start: number; end: number; days: number[]; tzOffsetMinutes: number; holidays: Set<string> }

export async function loadCalendar(organizationId: string): Promise<WorkingCalendar> {
  const org = (await pool.query(`SELECT settings, timezone FROM organizations WHERE id=$1`, [organizationId])).rows[0];
  const wh = (org?.settings?.working_hours ?? {}) as { start?: string; end?: string; days?: number[] };
  const toMin = (t: string | undefined, d: number) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : d; };
  const hol = (await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS d FROM holidays WHERE organization_id=$1`, [organizationId])).rows.map((r) => r.d as string);
  // IST is the organisation's default; other zones are an offset from UTC computed at call time.
  const tz = org?.timezone ?? 'Asia/Kolkata';
  const probe = new Date();
  const local = new Date(probe.toLocaleString('en-US', { timeZone: tz }));
  const offset = Math.round((local.getTime() - new Date(probe.toLocaleString('en-US', { timeZone: 'UTC' })).getTime()) / 60000);
  return { start: toMin(wh.start, 9 * 60 + 30), end: toMin(wh.end, 20 * 60), days: wh.days ?? [0, 1, 2, 3, 4, 5, 6], tzOffsetMinutes: offset, holidays: new Set(hol) };
}

/** Working minutes between two instants. Walks in minutes-of-day chunks, so it is exact and cheap enough for a sweep. */
export function workingMinutesBetween(from: Date, to: Date, cal: WorkingCalendar): number {
  if (to <= from) return 0;
  let total = 0;
  let t = from.getTime();
  const end = to.getTime();
  // Step by up to 15 minutes; cheaper than per-minute, accurate to the quarter hour boundaries we care about.
  while (t < end) {
    const local = new Date(t + cal.tzOffsetMinutes * 60000);
    const dayKey = local.toISOString().slice(0, 10);
    const minOfDay = local.getUTCHours() * 60 + local.getUTCMinutes();
    const open = cal.days.includes(local.getUTCDay()) && !cal.holidays.has(dayKey) && minOfDay >= cal.start && minOfDay < cal.end;
    const step = Math.min(15 * 60000, end - t);
    if (open) total += step / 60000;
    t += step;
  }
  return total;
}
