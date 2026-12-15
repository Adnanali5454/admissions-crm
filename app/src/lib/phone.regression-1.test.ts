// Regression: ISSUE-001 — the same phone number written differently created separate leads
// Found by /qa on 2026-10-28: manual add, public forms and applications matched the raw text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalPhone, phoneKey } from './phone';

test('one number written six ways has one key and one stored form', () => {
  const forms = ['9000000008', '+91 90000 00008', '+919000000008', '09000000008', '90000-00008', ' 90000 00008 '];
  assert.equal(new Set(forms.map(phoneKey)).size, 1);
  assert.equal(new Set(forms.map(canonicalPhone)).size, 1);
  assert.equal(canonicalPhone('+91 90000 00008'), '9000000008');
});

test('a foreign number keeps its country code, and nothing is invented from rubbish', () => {
  assert.equal(canonicalPhone('+971 50 123 4567'), '+971501234567');
  assert.equal(canonicalPhone('  '), '');
  assert.equal(canonicalPhone('abc'), 'abc');
});
