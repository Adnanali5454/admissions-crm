import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatProblem, renderReference } from './reference';

const day = new Date('2026-09-15T10:00:00Z');

test('the default format renders the way an applicant would read it aloud', () => {
  assert.equal(renderReference('APP-{YYYY}-{00000}', 42, day), 'APP-2026-00042');
});

test('a counter wider than its padding is not truncated', () => {
  // Padding is a minimum, not a maximum. Truncating would issue a duplicate.
  assert.equal(renderReference('APP-{000}', 123456, day), 'APP-123456');
});

test('every token renders', () => {
  assert.equal(renderReference('{YY}{MM}-{#}', 7, day), '2609-7');
});

test('literal text around the tokens survives', () => {
  assert.equal(renderReference('ACAD/ADM/{YYYY}/{0000}', 9, day), 'ACAD/ADM/2026/0009');
});

test('a format with no counter is refused — it would issue the same number forever', () => {
  assert.match(formatProblem('APP-{YYYY}')!, /needs a counter/);
});

test('an unknown token is named rather than silently printed', () => {
  assert.match(formatProblem('APP-{QUARTER}-{000}')!, /\{QUARTER\} is not a token/);
});

test('an empty format is refused', () => {
  assert.ok(formatProblem('   '));
});

test('the default format passes its own validator', () => {
  assert.equal(formatProblem('APP-{YYYY}-{00000}'), null);
});

test('a reference is stable for a given counter and date', () => {
  assert.equal(
    renderReference('APP-{YYYY}-{00000}', 42, day),
    renderReference('APP-{YYYY}-{00000}', 42, day));
});
