// Regression: ISSUE-003 — a NUL byte in a search or a text field came back as an HTTP 500
// Found by /qa on 2026-10-28: /leads?q=a%00b
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '@/db/client';

test('a NUL byte in a query parameter is removed instead of rejected by Postgres', async () => {
  const r = await pool.query('SELECT $1::text AS v, length($1::text) AS n', ['a\u0000b']);
  assert.equal(r.rows[0].v, 'ab');
  assert.equal(Number(r.rows[0].n), 2);
  await pool.end();
});
