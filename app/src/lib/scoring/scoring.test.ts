import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreActivity, applyDelta, decayEngagement, bandFor,
  type ScoringRule, type ScoreState,
} from './engine';
import { canContact, DEFAULT_POLICY, type ContactContext } from '../governance/contact';

const rules = new Map<string, ScoringRule>([
  ['call_inbound_answered', { activityKey: 'call_inbound_answered', dimension: 'engagement', points: 15, recurrence: 'every_time', enabled: true, support: 'tracked' }],
  ['call_outbound_answered', { activityKey: 'call_outbound_answered', dimension: 'engagement', points: 5, recurrence: 'every_time', enabled: true, support: 'tracked' }],
  ['email_verified', { activityKey: 'email_verified', dimension: 'engagement', points: 10, recurrence: 'first_time_only', enabled: true, support: 'tracked' }],
  ['source_quality', { activityKey: 'source_quality', dimension: 'fit', points: 20, recurrence: 'first_time_only', enabled: true, support: 'tracked' }],
  ['whatsapp_bot_replied', { activityKey: 'whatsapp_bot_replied', dimension: 'engagement', points: 3, recurrence: 'every_time', enabled: true, support: 'capable' }],
  ['sms_delivered', { activityKey: 'sms_delivered', dimension: 'engagement', points: 2, recurrence: 'every_time', enabled: false, support: 'tracked' }],
]);

const fresh = (over: Partial<ScoreState> = {}): ScoreState =>
  ({ fit: 0, engagement: 0, frozen: false, lastDecayedAt: null, seen: new Set(), ...over });

describe('scoring rules', () => {
  test('a tracked, enabled rule scores', () => {
    const d = scoreActivity('call_inbound_answered', rules, fresh());
    assert.equal(d.applied, true);
    assert.equal(d.points, 15);
    assert.equal(d.dimension, 'engagement');
  });

  test('a disabled rule scores nothing and says why', () => {
    const d = scoreActivity('sms_delivered', rules, fresh());
    assert.equal(d.applied, false);
    assert.equal(d.reason, 'rule disabled');
  });

  test('a "capable" but uninstrumented activity scores nothing', () => {
    const d = scoreActivity('whatsapp_bot_replied', rules, fresh());
    assert.equal(d.applied, false);
    assert.match(d.reason, /not instrumented/);
  });

  test('first_time_only fires once and then stops', () => {
    let st = fresh();
    const first = scoreActivity('email_verified', rules, st);
    assert.equal(first.applied, true);
    st = applyDelta(st, first, 'email_verified');
    const second = scoreActivity('email_verified', rules, st);
    assert.equal(second.applied, false);
    assert.match(second.reason, /already counted/);
    assert.equal(st.engagement, 10);
  });

  test('every_time fires repeatedly', () => {
    let st = fresh();
    for (let i = 0; i < 3; i++) {
      st = applyDelta(st, scoreActivity('call_outbound_answered', rules, st), 'call_outbound_answered');
    }
    assert.equal(st.engagement, 15);
  });
});

describe('the inversion this fixes', () => {
  test('a terminal lead stops accruing engagement', () => {
    let st = fresh({ engagement: 80, frozen: true });
    for (let i = 0; i < 100; i++) {
      const d = scoreActivity('call_outbound_answered', rules, st);
      assert.equal(d.applied, false);
      st = applyDelta(st, d, 'call_outbound_answered');
    }
    assert.equal(st.engagement, 80, 'a frozen score must not move');
  });

  test('fit still applies to a frozen lead — it is a standing judgement', () => {
    const st = fresh({ frozen: true });
    const d = scoreActivity('source_quality', rules, st);
    assert.equal(d.applied, true);
    assert.equal(d.dimension, 'fit');
  });

  test('persistence cannot manufacture an unbounded score', () => {
    // 676 activities is the real figure observed on one lead in the old system.
    let st = fresh();
    for (let i = 0; i < 676; i++) {
      st = applyDelta(st, scoreActivity('call_outbound_answered', rules, st), 'call_outbound_answered');
    }
    assert.ok(st.engagement <= 200, `engagement capped, got ${st.engagement}`);
    // The old system produced 1,485 here.
    assert.ok(st.engagement < 1485);
  });

  test('fit is capped independently of engagement', () => {
    let st = fresh();
    for (let i = 0; i < 20; i++) {
      st = applyDelta(st, { dimension: 'fit', points: 20, applied: true, reason: 'x' }, `k${i}`);
    }
    assert.ok(st.fit <= 100);
  });
});

describe('decay', () => {
  const base = new Date('2026-01-01T00:00:00Z');
  test('halves over one half-life', () => {
    const after = decayEngagement(100, base, new Date('2026-01-31T00:00:00Z'));
    assert.ok(after >= 49 && after <= 51, `expected ~50, got ${after}`);
  });
  test('quarters over two half-lives', () => {
    const after = decayEngagement(100, base, new Date('2026-03-02T00:00:00Z'));
    assert.ok(after >= 24 && after <= 26, `expected ~25, got ${after}`);
  });
  test('no decay without a prior timestamp', () => {
    assert.equal(decayEngagement(100, null, new Date()), 100);
  });
  test('negative scores fade toward zero too', () => {
    const after = decayEngagement(-40, base, new Date('2026-01-31T00:00:00Z'));
    assert.ok(after > -40 && after < 0, `expected between -40 and 0, got ${after}`);
  });
});

describe('bands', () => {
  test('thresholds', () => {
    assert.equal(bandFor(80), 'hot');
    assert.equal(bandFor(60), 'hot');
    assert.equal(bandFor(30), 'warm');
    assert.equal(bandFor(10), 'cold');
    assert.equal(bandFor(-5), 'cold');
  });
});

describe('contact governance', () => {
  const ok: ContactContext = {
    contactsLast24h: 1, contactsLast7d: 3, lastContactAt: new Date('2026-09-12T08:00:00Z'),
    suppressed: false, localHour: 14,
  };
  const NOW = new Date('2026-09-12T12:00:00Z');

  test('permits a normal attempt', () => {
    assert.deepEqual(canContact(ok, DEFAULT_POLICY, NOW), { allowed: true });
  });

  test('blocks an uncontactable lead, and the block cannot be overridden', () => {
    const d = canContact({ ...ok, suppressed: true }, DEFAULT_POLICY, NOW);
    assert.equal(d.allowed, false);
    if (!d.allowed) {
      assert.equal(d.code, 'suppressed');
      assert.equal(d.overridable, false);
    }
  });

  test('blocks at the daily cap — the 676-call case', () => {
    const d = canContact({ ...ok, contactsLast24h: 8 }, DEFAULT_POLICY, NOW);
    assert.equal(d.allowed, false);
    if (!d.allowed) { assert.equal(d.code, 'daily_cap'); assert.equal(d.overridable, true); }
  });

  test('blocks at the weekly cap', () => {
    const d = canContact({ ...ok, contactsLast7d: 20 }, DEFAULT_POLICY, NOW);
    assert.equal(d.allowed, false);
    if (!d.allowed) assert.equal(d.code, 'weekly_cap');
  });

  test('enforces a minimum gap between attempts', () => {
    const d = canContact({ ...ok, lastContactAt: new Date('2026-09-12T11:40:00Z') }, DEFAULT_POLICY, NOW);
    assert.equal(d.allowed, false);
    if (!d.allowed) assert.equal(d.code, 'too_soon');
  });

  test('respects quiet hours', () => {
    const early = canContact({ ...ok, localHour: 6 }, DEFAULT_POLICY, NOW);
    const late = canContact({ ...ok, localHour: 23 }, DEFAULT_POLICY, NOW);
    assert.equal(early.allowed, false);
    assert.equal(late.allowed, false);
    if (!early.allowed) assert.equal(early.code, 'quiet_hours');
  });

  test('suppression takes precedence over every other reason', () => {
    const d = canContact({ ...ok, suppressed: true, contactsLast24h: 99, localHour: 3 }, DEFAULT_POLICY, NOW);
    if (!d.allowed) assert.equal(d.code, 'suppressed');
  });
});
