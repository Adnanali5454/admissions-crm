import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRung, ladderPosition, DUNNING_LADDER } from './dunning';

const day = 86_400_000;
const at = (offsetDays: number) => new Date(Date.UTC(2026, 0, 20) + offsetDays * day);
const due = at(0);

test('nothing is owed before the first rung falls due', () => {
  assert.equal(nextRung({ status: 'pending', dueAt: due, remindersSent: 0 }, at(-5)), null);
});

test('the courtesy reminder fires two days before the due date', () => {
  const r = nextRung({ status: 'pending', dueAt: due, remindersSent: 0 }, at(-2));
  assert.equal(r?.step, 1);
  assert.equal(r?.channel, 'whatsapp');
});

test('a settled payment leaves the ladder whatever its position', () => {
  for (const status of ['paid', 'failed', 'refunded', 'cancelled']) {
    assert.equal(nextRung({ status, dueAt: due, remindersSent: 1 }, at(30)), null, status);
  }
});

test('a payment with no due date is never chased', () => {
  assert.equal(nextRung({ status: 'pending', dueAt: null, remindersSent: 0 }, at(30)), null);
});

// The rung that matters most: a payment ignored for a month must not receive the whole
// ladder in one sweep, which is what a naive "send every overdue rung" loop would do.
test('a long-overdue payment gets one rung at a time, in order', () => {
  const seen: number[] = [];
  let sent = 0;
  for (let i = 0; i < DUNNING_LADDER.length + 2; i++) {
    const r = nextRung({ status: 'pending', dueAt: due, remindersSent: sent }, at(60));
    if (!r) break;
    seen.push(r.step);
    sent++;
  }
  assert.deepEqual(seen, DUNNING_LADDER.map((r) => r.step));
});

test('the ladder ends rather than looping', () => {
  assert.equal(nextRung({ status: 'pending', dueAt: due, remindersSent: DUNNING_LADDER.length }, at(365)), null);
});

test('a rung already sent is not re-offered until its successor falls due', () => {
  // step 2 fires one day after due; at day 0 with one sent, nothing is owed yet.
  assert.equal(nextRung({ status: 'pending', dueAt: due, remindersSent: 1 }, at(0)), null);
  assert.equal(nextRung({ status: 'pending', dueAt: due, remindersSent: 1 }, at(1))?.step, 2);
});

test('every rung escalates strictly later than the one before it', () => {
  for (let i = 1; i < DUNNING_LADDER.length; i++) {
    assert.ok(DUNNING_LADDER[i].afterDays > DUNNING_LADDER[i - 1].afterDays,
      `rung ${i + 1} must fall due after rung ${i}`);
  }
});

test('rung step numbers are 1..n with no gaps', () => {
  assert.deepEqual(DUNNING_LADDER.map((r) => r.step), DUNNING_LADDER.map((_, i) => i + 1));
});

test('a malformed due date is not chased rather than chased immediately', () => {
  assert.equal(nextRung({ status: 'pending', dueAt: 'not a date', remindersSent: 0 }, at(30)), null);
});

test('the ladder position reads plainly on the payments screen', () => {
  assert.match(ladderPosition({ status: 'pending', dueAt: due, remindersSent: 0 }), /not yet chased/);
  // The label has to fit a table cell without wrapping the row into three lines.
  for (const r of DUNNING_LADDER) assert.ok(r.label.length <= 20, `"${r.label}" is too long for the column`);
  assert.match(ladderPosition({ status: 'pending', dueAt: due, remindersSent: 2 }), /^2 sent/);
  assert.equal(ladderPosition({ status: 'paid', dueAt: due, remindersSent: 2 }), '—');
  assert.match(ladderPosition({ status: 'pending', dueAt: null, remindersSent: 0 }), /no due date/);
});
