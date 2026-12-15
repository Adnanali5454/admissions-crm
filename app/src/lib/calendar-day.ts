/**
 * A `YYYY-MM-DD` that is a real day in a range the database and the calendar can handle,
 * or undefined. A regex alone lets "2026-02-31" through (JavaScript rolls it into March,
 * Postgres refuses it) and "9999-12-31" (the week around it does not exist).
 */
export function calendarDay(v: string | null | undefined): string | undefined {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  if (v < '1900-01-01' || v > '2999-12-31') return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : undefined;
}
