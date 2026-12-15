import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workingMinutesBetween, type WorkingCalendar } from './business-hours';

const ist = (extra: Partial<WorkingCalendar> = {}): WorkingCalendar =>
  ({ start: 9 * 60 + 30, end: 20 * 60, days: [0, 1, 2, 3, 4, 5, 6], tzOffsetMinutes: 330, holidays: new Set(), ...extra });
const at = (iso: string) => new Date(iso); // all instants below are UTC

test('a lead arriving after closing has not been neglected by morning', () => {
  // 21:00 IST Mon -> 09:00 IST Tue: no working minutes.
  assert.equal(workingMinutesBetween(at('2026-10-05T15:30:00Z'), at('2026-10-06T03:30:00Z'), ist()), 0);
});
test('only open hours count', () => {
  // 09:00 IST -> 10:30 IST on one day: the first 30 minutes are before opening, so 60 count.
  assert.equal(workingMinutesBetween(at('2026-10-05T03:30:00Z'), at('2026-10-05T05:00:00Z'), ist()), 60);
});
test('a holiday does not count', () => {
  assert.equal(workingMinutesBetween(at('2026-10-05T04:00:00Z'), at('2026-10-05T10:00:00Z'), ist({ holidays: new Set(['2026-10-05']) })), 0);
});
test('days off are skipped', () => {
  // 2026-10-04 is a Sunday.
  assert.equal(workingMinutesBetween(at('2026-10-04T04:00:00Z'), at('2026-10-04T10:00:00Z'), ist({ days: [1, 2, 3, 4, 5] })), 0);
});
