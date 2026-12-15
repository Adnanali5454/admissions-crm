// Regression: ISSUE-008 — a 20-digit amount passed the form check and overflowed numeric(12,2) (500)
// Found by /qa on 2026-10-28
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMoney } from './money';

test('an amount that fits the column', () => {
  for (const ok of ['0', '1', '499.50', '9999999999', '9999999999.99']) assert.equal(isMoney(ok), true, ok);
  for (const bad of ['', '-1', '1e5', '99999999999999999999', '10000000000', '1.234', '1,000', 'abc', ' 5']) assert.equal(isMoney(bad), false, bad);
});
