import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compute, refuse, type Adjustment, type AdjustmentContext } from './adjustments';

const base: Adjustment = {
  id: 'a1', kind: 'coupon', code: 'SPRING', name: 'Spring 20%',
  basis: 'percent', value: 20, maxCap: null, appliesToNodeIds: [],
  validFrom: null, validTo: null, usageLimitTotal: null, usageLimitPerLead: 1,
  requiresApproval: false, stackable: true, active: true,
};
const adj = (o: Partial<Adjustment>): Adjustment => ({ ...base, ...o });
const ctx = (o: Partial<AdjustmentContext> = {}): AdjustmentContext => ({
  amount: 40000, taxonomyNodeId: 'course-1', existing: [], usedTotal: 0, usedByLead: 0, ...o,
});

test('a percentage comes off the original amount', () => {
  const r = compute(40000, [adj({ value: 20 })]);
  assert.equal(r.discount, 8000);
  assert.equal(r.net, 32000);
});

test('a cap limits what a percentage may take', () => {
  const r = compute(40000, [adj({ value: 20, maxCap: 5000 })]);
  assert.equal(r.discount, 5000);
  assert.equal(r.net, 35000);
});

test('a fixed amount comes off as itself', () => {
  const r = compute(40000, [adj({ basis: 'fixed', value: 2500 })]);
  assert.equal(r.net, 37500);
});

test('percentages apply before fixed amounts, whatever order they arrive in', () => {
  const pct = adj({ id: 'p', value: 10 });
  const fix = adj({ id: 'f', basis: 'fixed', value: 5000 });
  const a = compute(40000, [pct, fix]);
  const b = compute(40000, [fix, pct]);
  // 10% of 40,000 is 4,000 either way — not 10% of 35,000.
  assert.equal(a.net, b.net);
  assert.equal(a.net, 31000);
  assert.equal(a.lines[0].id, 'p');
});

test('nothing takes a fee below zero', () => {
  const r = compute(40000, [
    adj({ id: 'full', value: 100 }),
    adj({ id: 'extra', basis: 'fixed', value: 5000 }),
  ]);
  assert.equal(r.net, 0);
  assert.equal(r.discount, 40000);
  // The second line contributed nothing and is not reported as if it had.
  assert.equal(r.lines.length, 1);
});

test('money stays at two places', () => {
  const r = compute(33333.33, [adj({ value: 33 })]);
  assert.equal(r.discount, 11000);
  assert.equal(r.net, 22333.33);
});

test('a retired adjustment is refused', () => {
  assert.match(refuse(adj({ active: false }), ctx())!, /retired/);
});

test('validity windows are enforced at both ends', () => {
  const now = new Date('2026-06-15T00:00:00Z');
  assert.match(refuse(adj({ validFrom: new Date('2026-07-01') }), ctx({ now }))!, /not valid until/);
  assert.match(refuse(adj({ validTo: new Date('2026-06-01') }), ctx({ now }))!, /expired/);
  assert.equal(refuse(adj({ validFrom: new Date('2026-01-01'), validTo: new Date('2026-12-31') }), ctx({ now })), null);
});

test('a course-scoped adjustment refuses another course', () => {
  assert.match(refuse(adj({ appliesToNodeIds: ['course-2'] }), ctx())!, /does not apply to this course/);
  assert.equal(refuse(adj({ appliesToNodeIds: ['course-1'] }), ctx()), null);
});

test('the same adjustment cannot go on twice', () => {
  assert.match(refuse(base, ctx({ existing: [base] }))!, /already on this fee/);
});

test('a non-stackable adjustment refuses company in either direction', () => {
  const solo = adj({ id: 'solo', stackable: false, name: 'Sibling discount' });
  const other = adj({ id: 'other', name: 'Spring 20%' });
  // Arriving second.
  assert.match(refuse(solo, ctx({ existing: [other] }))!, /cannot be combined/);
  // Already there.
  assert.match(refuse(other, ctx({ existing: [solo] }))!, /Sibling discount/);
});

test('usage limits are enforced per organisation and per lead', () => {
  assert.match(refuse(adj({ usageLimitTotal: 50 }), ctx({ usedTotal: 50 }))!, /limit of 50/);
  assert.match(refuse(base, ctx({ usedByLead: 1 }))!, /already used/);
  assert.match(refuse(adj({ usageLimitPerLead: 3 }), ctx({ usedByLead: 3 }))!, /3 times/);
  assert.equal(refuse(adj({ usageLimitPerLead: 3 }), ctx({ usedByLead: 2 })), null);
});

test('a settled fee takes no further adjustment', () => {
  assert.match(refuse(base, ctx({ amount: 0 }))!, /already settled/);
});
