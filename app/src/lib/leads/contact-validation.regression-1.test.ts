// Regression: ISSUE-002/005 — a lead could be created or edited with phone "abc" or email "not-an-email"
// Found by /qa on 2026-10-28
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phoneProblem, emailProblem, nameProblem, clipName } from './contact-validation';

test('phone: blank is for the caller to judge, junk and short numbers are refused', () => {
  assert.equal(phoneProblem(null), null);
  assert.ok(phoneProblem('abc'));
  assert.ok(phoneProblem('123'));
  assert.ok(phoneProblem('zzz'));
  assert.equal(phoneProblem('+91 98765 43210'), null);
  assert.equal(phoneProblem('9876543210'), null);
});

test('email: needs one @ and a dotted domain', () => {
  assert.equal(emailProblem(null), null);
  assert.ok(emailProblem('not-an-email'));
  assert.ok(emailProblem('a@b'));
  assert.ok(emailProblem('a b@c.com'));
  assert.equal(emailProblem('a@b.co'), null);
});

test('name: a name is at most 100 characters', () => {
  assert.equal(nameProblem(null, 'First name'), null);
  assert.equal(nameProblem('A'.repeat(100), 'First name'), null);
  assert.match(nameProblem('A'.repeat(101), 'First name') ?? '', /First name must be 100/);
});

test('clipName keeps a pasted blob from becoming a 5,000-character name', () => {
  assert.equal(clipName(null), null);
  assert.equal(clipName('Asha'), 'Asha');
  assert.equal(clipName('Q'.repeat(5000))?.length, 100);
});
