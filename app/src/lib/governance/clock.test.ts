import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hourIn } from './clock';

/**
 * The bug this guards against: quiet hours were read from the server's clock, so
 * an organisation in IST running on a UTC host had its working day shifted five
 * and a half hours. Every message before 14:30 local was refused as out of hours
 * and everything up to 02:30 local was allowed.
 */

const noon_utc = new Date('2026-09-15T12:00:00Z');

test('the hour is read in the named timezone, not the process timezone', () => {
  assert.equal(hourIn('UTC', noon_utc), 12);
  assert.equal(hourIn('Asia/Kolkata', noon_utc), 17);   // +5:30
  assert.equal(hourIn('America/New_York', noon_utc), 8); // -4 in September
});

test('a working morning in Kolkata is inside 9–21 even when UTC says 06:00', () => {
  // 06:23 UTC is 11:53 in Kolkata. The old code called this "outside contact hours".
  const t = new Date('2026-09-15T06:23:00Z');
  const h = hourIn('Asia/Kolkata', t);
  assert.equal(h, 11);
  assert.ok(h >= 9 && h < 21);
});

test('late evening UTC is the middle of the night in Kolkata and must be refused', () => {
  // 22:00 UTC is 03:30 the next day in Kolkata — the old code would have allowed it.
  const t = new Date('2026-09-15T22:00:00Z');
  const h = hourIn('Asia/Kolkata', t);
  assert.equal(h, 3);
  assert.ok(h < 9);
});

test('midnight reads as 0, not 24', () => {
  // en-GB with hour12:false renders midnight as "24". Left unnormalised it compares
  // as later than every evening cut-off, so a "before 21:00" test passes at 1am.
  assert.equal(hourIn('UTC', new Date('2026-09-15T00:30:00Z')), 0);
  assert.equal(hourIn('Asia/Kolkata', new Date('2026-09-15T18:45:00Z')), 0);
});

test('an unknown timezone falls back rather than throwing inside a send', () => {
  assert.equal(hourIn('Not/AZone', noon_utc), hourIn('Asia/Kolkata', noon_utc));
});

test('a half-hour offset is handled, not rounded away', () => {
  assert.equal(hourIn('Asia/Kathmandu', new Date('2026-09-15T18:20:00Z')), 0); // +5:45
});
