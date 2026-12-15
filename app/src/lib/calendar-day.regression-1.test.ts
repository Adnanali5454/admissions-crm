// Regression: ISSUE-006/007 — impossible dates ("2026-02-31", "9999-12-31") reached Postgres or the calendar and returned a 500
// Found by /qa on 2026-10-28
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarDay } from './calendar-day';

test('only a real day in a usable range is a day', () => {
  assert.equal(calendarDay('2026-10-28'), '2026-10-28');
  assert.equal(calendarDay('2024-02-29'), '2024-02-29');
  for (const bad of ['2026-02-31', '2025-02-29', '2026-13-01', '0000-01-01', '9999-12-31', '2026-1-1', 'abc', '', null, undefined]) {
    assert.equal(calendarDay(bad as string | null | undefined), undefined, String(bad));
  }
});
