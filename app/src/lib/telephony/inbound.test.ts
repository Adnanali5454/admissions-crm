import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, normaliseNumber, syncStaleness, STALE_SYNC_DAYS, type DidConfig, type InboundCall } from './inbound';

const did = (over: Partial<DidConfig> = {}): DidConfig => ({
  id: 'd1', number: '+91 80 0000 0100', membershipId: 'm1',
  inboundStageId: 'st1', inboundChannelGroupId: 'cg1', inboundCampaign: 'inbound',
  createsLeads: true, active: true, ...over,
});

const call = (over: Partial<InboundCall> = {}): InboundCall => ({
  provider: 'knowlarity', providerCallId: 'c1',
  fromNumber: '+919876543210', toNumber: '+918000000100',
  status: 'answered', durationSeconds: 90, recordingUrl: null,
  occurredAt: new Date(), ...over,
});

/* ── number matching, which is where duplicate leads come from ───────────── */

test('the same number written three ways normalises to one', () => {
  const forms = ['+91 98765 43210', '098765 43210', '9876543210', '+919876543210'];
  const seen = new Set(forms.map(normaliseNumber));
  assert.equal(seen.size, 1, [...seen].join(' / '));
});

test('a short number is not silently truncated into a different one', () => {
  assert.equal(normaliseNumber('4718'), '4718');
});

test('nothing normalises to empty rather than to a wildcard', () => {
  assert.equal(normaliseNumber(null), '');
  assert.equal(normaliseNumber('  '), '');
});

/* ── the decision ───────────────────────────────────────────────────────── */

test('a known caller on a known number is matched to their lead', () => {
  const d = decide(call(), [did()], () => 'lead-1');
  assert.deepEqual(d, { action: 'match', didId: 'd1', leadId: 'lead-1', membershipId: 'm1' });
});

test('an unknown caller on a lead-creating number becomes a lead, with the number\'s attribution', () => {
  const d = decide(call(), [did()], () => null);
  assert.equal(d.action, 'create');
  if (d.action === 'create') {
    assert.equal(d.stageId, 'st1');
    assert.equal(d.channelGroupId, 'cg1');
    assert.equal(d.membershipId, 'm1');
  }
});

test('a number set not to create leads records the call and says why', () => {
  const d = decide(call(), [did({ createsLeads: false })], () => null);
  assert.equal(d.action, 'record_only');
  if (d.action === 'record_only') assert.match(d.reason, /not to create leads/);
});

test('a known caller still matches on a number that does not create leads', () => {
  // The rule is about strangers. Somebody already in the pipeline calling the
  // finance line is still that person, and the call belongs on their timeline.
  const d = decide(call(), [did({ createsLeads: false })], () => 'lead-1');
  assert.equal(d.action, 'match');
});

test('a call to a number we do not know is recorded, not guessed at', () => {
  const d = decide(call({ toNumber: '+912200000000' }), [did()], () => null);
  assert.equal(d.action, 'record_only');
  if (d.action === 'record_only') {
    assert.equal(d.didId, null);
    assert.match(d.reason, /Sync the DID list/);
  }
});

test('a withheld caller id is recorded against the number it reached', () => {
  const d = decide(call({ fromNumber: null }), [did()], () => null);
  assert.equal(d.action, 'record_only');
  if (d.action === 'record_only') {
    assert.equal(d.didId, 'd1');
    assert.match(d.reason, /withheld/);
  }
});

test('an inactive DID does not catch calls', () => {
  const d = decide(call(), [did({ active: false })], () => 'lead-1');
  assert.equal(d.action, 'record_only');
});

test('the caller is matched on digits, however the provider formatted them', () => {
  let asked = '';
  decide(call({ fromNumber: '098765 43210' }), [did()], (n) => { asked = n; return null; });
  assert.equal(asked, '9876543210');
});

test('a provider that formats our own DID differently still matches it', () => {
  const d = decide(call({ toNumber: '08000000100' }), [did({ number: '+918000000100' })], () => 'l1');
  assert.equal(d.action, 'match');
});

/* ── staleness, the thing that goes wrong silently ──────────────────────── */

test('a DID list that has never synced counts as stale', () => {
  assert.deepEqual(syncStaleness(null), { days: null, stale: true });
});

test('a list synced 52 days ago is stale, and says how many days', () => {
  const now = new Date('2026-09-15T00:00:00Z');
  const then = new Date('2026-07-25T00:00:00Z');
  const r = syncStaleness(then, now);
  assert.equal(r.days, 52);
  assert.equal(r.stale, true);
});

test('a list synced today is not stale', () => {
  const now = new Date('2026-09-15T12:00:00Z');
  assert.equal(syncStaleness(new Date('2026-09-15T08:00:00Z'), now).stale, false);
});

test('the threshold is a boundary, not an approximation', () => {
  const now = new Date('2026-09-15T00:00:00Z');
  const edge = new Date(now.getTime() - STALE_SYNC_DAYS * 86_400_000);
  assert.equal(syncStaleness(edge, now).stale, true);
  const inside = new Date(now.getTime() - (STALE_SYNC_DAYS - 1) * 86_400_000);
  assert.equal(syncStaleness(inside, now).stale, false);
});
