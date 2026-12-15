/**
 * Reading what an old system wrote — dates in two formats and two timezones, phone numbers in
 * every shape, and the cleaning rules that stop a migrated lead from distorting a report.
 * Pure, so the rules are proved by tests rather than by a bad import.
 */

/** `dd/mm/yyyy, HH:MM:SS` is IST text; a JavaScript date string (`Tue Oct 13 2026 18:42:55 GMT+0000`) carries its own offset. */
export function parseLegacyDate(raw: string, sourceOffsetMinutes = 330): Date | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) {
    const [, dd, mm, yyyy, hh = '0', mi = '0', ss = '0'] = m;
    const day = +dd, mon = +mm, h = +hh, min = +mi, sec = +ss;
    if (mon < 1 || mon > 12 || day < 1 || day > 31 || h > 23 || min > 59 || sec > 59) return null;
    const utc = Date.UTC(+yyyy, mon - 1, day, h, min, sec) - sourceOffsetMinutes * 60000;
    const d = new Date(utc);
    // Reject 31/02 and friends: Date rolls them forward silently.
    const back = new Date(utc + sourceOffsetMinutes * 60000);
    if (back.getUTCDate() !== day || back.getUTCMonth() !== mon - 1) return null;
    return d;
  }
  if (/GMT|UTC|Z$|[+-]\d{2}:?\d{2}$/.test(s) || /^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export type PhoneClass = 'valid' | 'foreign' | 'suspect' | 'none' | 'lost_digits';
export interface PhoneResult { value: string | null; klass: PhoneClass }

/** Indian mobiles are ten digits starting 6–9; foreign numbers keep their `+cc…`; nothing is guessed. */
export function normalisePhone(raw: string | null | undefined): PhoneResult {
  const s = String(raw ?? '').trim();
  if (!s) return { value: null, klass: 'none' };
  // Excel's scientific notation means the file lost digits; the row is refused rather than guessed at.
  if (/^\d(\.\d+)?[eE]\+?\d+$/.test(s)) return { value: null, klass: 'lost_digits' };
  const plus = s.startsWith('+');
  const d = s.replace(/\D/g, '');
  if (d.length < 8 || d.length > 15) return { value: null, klass: 'none' };
  if (plus && !d.startsWith('91')) return { value: `+${d}`, klass: 'foreign' };
  let ten = d;
  if (d.length === 12 && d.startsWith('91')) ten = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) ten = d.slice(1);
  else if (d.length === 13 && d.startsWith('091')) ten = d.slice(3);
  if (ten.length !== 10) return { value: null, klass: 'none' };
  return { value: ten, klass: /^[6-9]/.test(ten) ? 'valid' : 'suspect' };
}

const clean = (s: string | undefined | null) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** "Unknown" is a label the old system used for missing values, and also a real channel: store real blanks as null. */
export const nullIfUnknown = (v: string | undefined | null): string | null => {
  const c = clean(v);
  return !c || c.toLowerCase() === 'unknown' ? null : c;
};

/** Test rows and job applicants must not count as learner leads. */
export function classifyRow(v: { source?: string; medium?: string; platform?: string; name?: string }): { isTest: boolean; leadType: 'learner_prospect' | 'job_applicant' } {
  const test = /\b(test|notesting|dummy)\b/i.test(`${v.name ?? ''} ${v.platform ?? ''}`) || /^local$/i.test(v.platform ?? '');
  const job = /^(indeed|naukri|linkedin jobs)$/i.test(clean(v.source));
  return { isTest: test, leadType: job ? 'job_applicant' : 'learner_prospect' };
}

export const parseBool = (v: string | undefined) => /^(true|yes|y|1)$/i.test(clean(v));
