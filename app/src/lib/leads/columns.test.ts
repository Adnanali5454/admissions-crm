import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEAD_COLUMNS, COLUMN_BY_KEY, DEFAULT_COLUMNS, cleanColumns, extraSelect, sortExprFor } from './columns';

test('a saved column list keeps only known columns, once each, in order', () => {
  assert.deepEqual(cleanColumns(['phone', 'bogus', 'phone', 'stage_name', 42, null]), ['phone', 'stage_name']);
});

test('an empty or unreadable choice falls back to the standard columns', () => {
  assert.deepEqual(cleanColumns([]), DEFAULT_COLUMNS);
  assert.deepEqual(cleanColumns('lead'), DEFAULT_COLUMNS);
  assert.deepEqual(cleanColumns(['nope']), DEFAULT_COLUMNS);
});

test('the SQL select list is built only from registry keys, never from the request', () => {
  const sql = extraSelect(['phone', 'x"); DROP TABLE leads;--', 'lead', 'aging_days']);
  assert.ok(!/DROP/i.test(sql));
  assert.match(sql, /AS "x_phone"/);
  assert.match(sql, /AS "x_aging_days"/);
  assert.ok(!/x_lead"/.test(sql), 'core columns are selected by the query itself');
});

test('every column has a unique key and every extra column has SQL', () => {
  assert.equal(new Set(LEAD_COLUMNS.map((c) => c.key)).size, LEAD_COLUMNS.length);
  for (const c of LEAD_COLUMNS) if (!c.core) assert.ok(c.expr, `${c.key} needs an expression`);
  assert.ok(DEFAULT_COLUMNS.every((k) => COLUMN_BY_KEY.get(k)?.core));
});

test('lead aging sorts by age, not by the date it was created', () => {
  assert.equal(sortExprFor('aging_days'), '(now() - l.created_at)');
  assert.equal(sortExprFor('not-a-column'), undefined);
});

test('the 2nd and 3rd enquiry have source, channel, medium and campaign columns', () => {
  for (const n of ['src2_source', 'src2_channel', 'src2_medium', 'src2_campaign', 'src3_source', 'src3_channel', 'src3_medium', 'src3_campaign']) {
    assert.ok(COLUMN_BY_KEY.has(n), n);
  }
});
