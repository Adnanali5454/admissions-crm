import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionSecret } from './secret';

const saved = process.env.SESSION_SECRET;
test.afterEach(() => {
  if (saved === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = saved;
});

test('the configured session secret is used', () => {
  process.env.SESSION_SECRET = 'a-test-secret';
  assert.equal(sessionSecret(), 'a-test-secret');
});

test('a missing or empty session secret is an error, never a built-in default', () => {
  delete process.env.SESSION_SECRET;
  assert.throws(() => sessionSecret(), /SESSION_SECRET is not set/);
  process.env.SESSION_SECRET = '';
  assert.throws(() => sessionSecret(), /SESSION_SECRET is not set/);
});
