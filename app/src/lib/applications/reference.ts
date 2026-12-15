/**
 * Human-readable application numbers.
 *
 * `APP-2026-00042` is what an applicant quotes on the phone, writes on a form and
 * screenshots to a parent. A uuid is none of those things, which is why the
 * product we replaced had a configurable format and why it is copied here.
 *
 * Two properties matter and both are easy to get wrong.
 *
 * It must be **unique**, which means the counter is allocated by the database in
 * the same statement that reads it, never by reading a number and then writing it
 * back. Two applications submitted in the same second is not an edge case in an
 * admissions cycle, it is Monday morning.
 *
 * It must be **stable**. Once issued, the number is what the applicant has. So it
 * is written once, on submission, and changing the format afterwards changes the
 * next number rather than renumbering the ones already out in the world.
 */

export interface FormatToken { token: string; meaning: string }

/** What a format string may contain. Anything else is literal text. */
export const TOKENS: FormatToken[] = [
  { token: '{YYYY}', meaning: 'four-digit year' },
  { token: '{YY}', meaning: 'two-digit year' },
  { token: '{MM}', meaning: 'two-digit month' },
  { token: '{00000}', meaning: 'the counter, padded to five digits' },
  { token: '{0000}', meaning: 'the counter, padded to four digits' },
  { token: '{000}', meaning: 'the counter, padded to three digits' },
  { token: '{#}', meaning: 'the counter, unpadded' },
];

const COUNTER = /\{(0+|#)\}/;

export function formatProblem(format: string): string | null {
  if (!format.trim()) return 'Give the format something to produce.';
  if (format.length > 64) return 'That format is longer than any reference anyone will read out.';
  if (!COUNTER.test(format)) {
    return 'The format needs a counter — {00000}, {0000}, {000} or {#} — or every application gets the same number.';
  }
  const unknown = [...format.matchAll(/\{[^}]*\}/g)]
    .map((m) => m[0])
    .filter((t) => !TOKENS.some((k) => k.token === t));
  if (unknown.length) {
    return `${unknown.join(', ')} ${unknown.length === 1 ? 'is not a token' : 'are not tokens'} this format understands.`;
  }
  return null;
}

/** Render one reference. Pure, so the preview on the settings screen cannot lie. */
export function renderReference(format: string, counter: number, now: Date = new Date()): string {
  const yyyy = String(now.getFullYear());
  return format
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{YY\}/g, yyyy.slice(-2))
    .replace(/\{MM\}/g, String(now.getMonth() + 1).padStart(2, '0'))
    .replace(/\{(0+)\}/g, (_m, zeros: string) => String(counter).padStart(zeros.length, '0'))
    .replace(/\{#\}/g, String(counter));
}
