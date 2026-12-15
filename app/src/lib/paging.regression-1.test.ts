// Regression: ISSUE-003 — ?page=abc reached SQL as OFFSET NaN and returned a 500
// Found by /qa on 2026-10-28
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageNum } from './paging';

test('a page number nobody can break the list with', () => {
  assert.equal(pageNum(undefined), 1);
  assert.equal(pageNum('abc'), 1);
  assert.equal(pageNum('Infinity'), 1);
  assert.equal(pageNum('-4'), 1);
  assert.equal(pageNum('0'), 1);
  assert.equal(pageNum('2.9'), 2);
  assert.equal(pageNum('7'), 7);
  assert.equal(pageNum('99999999999'), 1_000_000);
});
