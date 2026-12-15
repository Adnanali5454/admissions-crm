// Regression: ISSUE-004 — follow-ups could be set in the past or years ahead
// Found by /qa on 2026-10-28: dueAt 2020-01-01 and 9999-12-31 were both accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followupDateProblem } from './engine';

const now = new Date('2026-10-28T12:00:00+05:30');

test('a past date is refused, a few minutes of slack is allowed', () => {
  assert.match(followupDateProblem(new Date('2020-01-01T10:00:00+05:30'), now) ?? '', /past/);
  assert.match(followupDateProblem(new Date('2026-10-28T11:00:00+05:30'), now) ?? '', /past/);
  assert.equal(followupDateProblem(new Date('2026-10-28T11:57:00+05:30'), now), null);
});

test('a date beyond two years is refused, tomorrow is fine, empty means none', () => {
  assert.match(followupDateProblem(new Date('9999-12-31T23:59:00Z'), now) ?? '', /two years/);
  assert.match(followupDateProblem(new Date('2099-12-31T10:00:00Z'), now) ?? '', /two years/);
  assert.equal(followupDateProblem(new Date('2026-10-29T11:00:00+05:30'), now), null);
  assert.equal(followupDateProblem(null, now), null);
  assert.match(followupDateProblem(new Date('nope'), now) ?? '', /not valid/);
});
