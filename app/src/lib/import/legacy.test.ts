import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLegacyDate, normalisePhone, nullIfUnknown, classifyRow } from './legacy';

test('IST text converts to UTC', () => {
  assert.equal(parseLegacyDate('13/10/2026, 18:42:55')!.toISOString(), '2026-10-13T13:12:55.000Z');
});
test('JS date strings keep their own offset', () => {
  assert.equal(parseLegacyDate('Tue Oct 13 2026 18:42:55 GMT+0000')!.toISOString(), '2026-10-13T18:42:55.000Z');
});
test('impossible dates are refused, not rolled forward', () => {
  assert.equal(parseLegacyDate('31/02/2026, 10:00:00'), null);
  assert.equal(parseLegacyDate('13/13/2026, 10:00:00'), null);
  assert.equal(parseLegacyDate('13/10/2026, 25:00:00'), null);
  assert.equal(parseLegacyDate('nonsense'), null);
});
test('phones: one number written four ways', () => {
  for (const raw of ['+91 98765 43210', '098765 43210', '9876543210', '+919876543210', '091-9876543210']) {
    assert.deepEqual(normalisePhone(raw), { value: '9876543210', klass: 'valid' }, raw);
  }
});
test('phones: foreign, suspect, lost digits, none', () => {
  assert.deepEqual(normalisePhone('+1 415 555 0132'), { value: '+14155550132', klass: 'foreign' });
  assert.equal(normalisePhone('5876543210').klass, 'suspect');
  assert.equal(normalisePhone('9.8E+09').klass, 'lost_digits');
  assert.equal(normalisePhone('123').klass, 'none');
});
test('Unknown becomes null; test and job rows are classified', () => {
  assert.equal(nullIfUnknown(' Unknown '), null);
  assert.equal(nullIfUnknown('Paid Ads'), 'Paid Ads');
  assert.deepEqual(classifyRow({ source: 'Indeed', platform: 'ig' }), { isTest: false, leadType: 'job_applicant' });
  assert.equal(classifyRow({ platform: 'local' }).isTest, true);
});
