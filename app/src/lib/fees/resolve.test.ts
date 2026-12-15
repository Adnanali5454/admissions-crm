import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFee, orderComponents, unconfigured, type FeeSchedule } from './resolve';

const PROFESSION = 'aaaaaaaa-0000-0000-0000-000000000001';
const CITY = 'aaaaaaaa-0000-0000-0000-000000000002';

const schedule = (over: Partial<FeeSchedule> = {}): FeeSchedule => ({
  id: 's1', component: 'application', amount: '1000.00', currency: 'INR',
  variesByFieldIds: [], variants: [], active: true, ...over,
});

test('a flat fee resolves to its base amount', () => {
  const r = resolveFee(schedule(), {});
  assert.equal(r.amount, 1000);
  assert.equal(r.incomplete, false);
});

test('a fee that varies by a field takes the matching variant', () => {
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [
      { match: { [PROFESSION]: 'working_professional' }, amount: '2500.00' },
      { match: { [PROFESSION]: 'student' }, amount: '500.00' },
    ],
  }), { [PROFESSION]: 'student' });
  assert.equal(r.amount, 500);
});

test('variant order is the author\'s, and the first match wins', () => {
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [
      { match: { [PROFESSION]: 'student' }, amount: '500.00' },
      { match: { [PROFESSION]: 'student' }, amount: '900.00' },
    ],
  }), { [PROFESSION]: 'student' });
  assert.equal(r.amount, 500);
});

test('matching is case and whitespace insensitive', () => {
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [{ match: { [PROFESSION]: 'Student' }, amount: '500.00' }],
  }), { [PROFESSION]: '  STUDENT ' });
  assert.equal(r.amount, 500);
});

test('a variant needing two fields only matches when both agree', () => {
  const s = schedule({
    variesByFieldIds: [PROFESSION, CITY],
    variants: [{ match: { [PROFESSION]: 'student', [CITY]: 'pune' }, amount: '300.00' }],
  });
  assert.equal(resolveFee(s, { [PROFESSION]: 'student', [CITY]: 'pune' }).amount, 300);
  assert.equal(resolveFee(s, { [PROFESSION]: 'student', [CITY]: 'delhi' }).amount, 1000);
});

test('an unanswered pricing field makes the fee undecided rather than the base price', () => {
  // The distinction matters: quoting the base price to somebody whose answer would
  // have priced them differently is a number they will later dispute.
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [{ match: { [PROFESSION]: 'student' }, amount: '500.00' }],
  }), {});
  assert.equal(r.incomplete, true);
  assert.match(r.reason, /not decided/);
});

test('an answered field with no matching variant falls back to standard, and says so', () => {
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [{ match: { [PROFESSION]: 'student' }, amount: '500.00' }],
  }), { [PROFESSION]: 'retired' });
  assert.equal(r.amount, 1000);
  assert.equal(r.incomplete, false);
  assert.match(r.reason, /no special rate/);
});

test('the reason names the answer in words, not field ids', () => {
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [{ match: { [PROFESSION]: 'student' }, amount: '500.00' }],
  }), { [PROFESSION]: 'student' }, () => 'Student');
  assert.equal(r.reason, 'Student');
  assert.equal(r.reason.includes(PROFESSION), false);
});

test('a multi-select answer is compared as a whole, not per element', () => {
  const r = resolveFee(schedule({
    variesByFieldIds: [PROFESSION],
    variants: [{ match: { [PROFESSION]: 'a,b' }, amount: '77.00' }],
  }), { [PROFESSION]: ['a', 'b'] });
  assert.equal(r.amount, 77);
});

test('components come back in the order money is collected', () => {
  const out = orderComponents([
    { component: 'course' }, { component: 'application' },
    { component: 'installment' }, { component: 'registration' },
  ]);
  assert.deepEqual(out.map((x) => x.component),
    ['application', 'registration', 'course', 'installment']);
});

test('a course with no fee configured is named, with what is missing', () => {
  const gaps = unconfigured(
    [{ id: 'c1', name: 'PG Diploma' }, { id: 'c2', name: 'Advanced Diploma' }],
    [{ taxonomyNodeId: 'c1', component: 'application' }]);
  assert.deepEqual(gaps, [
    { course: 'PG Diploma', missing: ['course'] },
    { course: 'Advanced Diploma', missing: ['application', 'course'] },
  ]);
});

test('a fully configured course is not flagged', () => {
  assert.deepEqual(
    unconfigured([{ id: 'c1', name: 'X' }],
      [{ taxonomyNodeId: 'c1', component: 'application' }, { taxonomyNodeId: 'c1', component: 'course' }]),
    []);
});
