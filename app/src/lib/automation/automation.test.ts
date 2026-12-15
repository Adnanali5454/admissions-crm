import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  selectAutomations, applyFirstMatchForRouting, runAutomation,
  interpolateConfig, varsReferenced,
  type Automation, type Ports, type TriggerEvent,
} from './engine';
import { buildCatalogue } from '@/lib/conditions';

const catalogue = buildCatalogue();

/** An in-memory Ports implementation that records what the engine asked for. */
function makePorts(over: Partial<Ports> = {}) {
  const calls: { fn: string; args: unknown[] }[] = [];
  const cursors = new Map<string, number>();
  const rec = (fn: string) => (...args: unknown[]) => { calls.push({ fn, args }); return Promise.resolve(); };
  const ports: Ports = {
    assign: rec('assign') as Ports['assign'],
    nextRoundRobin: async (automationId, pool) => {
      calls.push({ fn: 'nextRoundRobin', args: [automationId, pool] });
      const i = cursors.get(automationId) ?? 0;
      cursors.set(automationId, i + 1);
      return pool.length ? pool[i % pool.length] : null;
    },
    leastLoaded: async (pool) => { calls.push({ fn: 'leastLoaded', args: [pool] }); return pool[0] ?? null; },
    moveStage: rec('moveStage') as Ports['moveStage'],
    setField: rec('setField') as Ports['setField'],
    addTag: rec('addTag') as Ports['addTag'],
    send: rec('send') as Ports['send'],
    notify: rec('notify') as Ports['notify'],
    createTask: rec('createTask') as Ports['createTask'],
    createFollowup: rec('createFollowup') as Ports['createFollowup'],
    webhook: rec('webhook') as Ports['webhook'],
    pushIntegration: rec('pushIntegration') as Ports['pushIntegration'],
    metaCapi: rec('metaCapi') as Ports['metaCapi'],
    schedule: async (...a) => { calls.push({ fn: 'schedule', args: a }); return true; },
    canContact: async () => true,
    ...over,
  };
  return { ports, calls, names: () => calls.map((c) => c.fn) };
}

const auto = (over: Partial<Automation> = {}): Automation => ({
  id: 'a1', name: 'test', trigger: 'lead_created', triggerConfig: {},
  conditions: null, actions: [], priority: 100, isRouting: false, active: true,
  ...over,
});

const event: TriggerEvent = {
  trigger: 'lead_created', organizationId: 'org', leadId: 'lead-1',
  record: { source: 'src-meta', stage: 'stage-fresh', score: { engagement: 70 }, counters: { outgoing_unanswered: 2 } },
};

describe('selection', () => {
  test('matches on trigger and skips inactive', () => {
    const list = [
      auto({ id: 'a', trigger: 'lead_created' }),
      auto({ id: 'b', trigger: 'stage_changed' }),
      auto({ id: 'c', trigger: 'lead_created', active: false }),
    ];
    const got = selectAutomations(list, event, catalogue).map((a) => a.id);
    assert.deepEqual(got, ['a']);
  });

  test('applies conditions using the shared engine', () => {
    const list = [
      auto({ id: 'match', conditions: { any: [{ all: [{ key: 'source', op: 'is', value: 'src-meta' }] as never }] } }),
      auto({ id: 'nomatch', conditions: { any: [{ all: [{ key: 'source', op: 'is', value: 'src-other' }] as never }] } }),
    ];
    const got = selectAutomations(list, event, catalogue).map((a) => a.id);
    assert.deepEqual(got, ['match']);
  });

  test('conditions the old rules engine could not express now select correctly', () => {
    const list = [
      auto({ id: 'hot', conditions: { any: [{ all: [{ key: 'score.engagement', op: 'gt', value: 50 }] as never }] } }),
      auto({ id: 'cold', conditions: { any: [{ all: [{ key: 'score.engagement', op: 'lt', value: 20 }] as never }] } }),
    ];
    assert.deepEqual(selectAutomations(list, event, catalogue).map((a) => a.id), ['hot']);
  });

  test('orders by priority', () => {
    const list = [auto({ id: 'low', priority: 200 }), auto({ id: 'high', priority: 10 })];
    assert.deepEqual(selectAutomations(list, event, catalogue).map((a) => a.id), ['high', 'low']);
  });

  test('stage_changed honours from/to in the trigger config', () => {
    const e: TriggerEvent = { ...event, trigger: 'stage_changed', fromStageId: 's1', toStageId: 's2' };
    const list = [
      auto({ id: 'exact', trigger: 'stage_changed', triggerConfig: { fromStage: 's1', toStage: 's2' } }),
      auto({ id: 'wrongTo', trigger: 'stage_changed', triggerConfig: { toStage: 's9' } }),
      auto({ id: 'anyMove', trigger: 'stage_changed', triggerConfig: {} }),
    ];
    assert.deepEqual(selectAutomations(list, e, catalogue).map((a) => a.id).sort(), ['anyMove', 'exact']);
  });

  test('routing is first-match-wins, other automations all run', () => {
    const selected = [
      auto({ id: 'r1', isRouting: true, priority: 1 }),
      auto({ id: 'r2', isRouting: true, priority: 2 }),
      auto({ id: 'n1' }), auto({ id: 'n2' }),
    ];
    assert.deepEqual(applyFirstMatchForRouting(selected).map((a) => a.id), ['r1', 'n1', 'n2']);
  });
});

describe('actions', () => {
  test('round robin distributes evenly and advances a shared cursor', async () => {
    const { ports, calls } = makePorts();
    const a = auto({ actions: [{ id: 'x', type: 'assign_round_robin', config: { pool: ['m1', 'm2', 'm3'] } }] });
    const assigned: string[] = [];
    for (let i = 0; i < 6; i++) {
      await runAutomation(a, event, ports);
      const last = calls.filter((c) => c.fn === 'assign').at(-1);
      assigned.push(last!.args[1] as string);
    }
    assert.deepEqual(assigned, ['m1', 'm2', 'm3', 'm1', 'm2', 'm3']);
  });

  test('round robin with an empty pool skips rather than throwing', async () => {
    const { ports } = makePorts();
    const a = auto({ actions: [{ id: 'x', type: 'assign_round_robin', config: { pool: [] } }] });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.status, 'done');
    assert.equal(r.steps[0].status, 'skipped');
  });

  test('messaging actions respect contact governance', async () => {
    const { ports, names } = makePorts({ canContact: async () => false });
    const a = auto({ actions: [{ id: 'x', type: 'send_whatsapp', config: { templateId: 't1' } }] });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.steps[0].status, 'skipped');
    assert.match(r.steps[0].detail ?? '', /contact governance/);
    assert.ok(!names().includes('send'), 'no message may be sent when governance blocks');
  });

  test('messaging proceeds when governance allows', async () => {
    const { ports, names } = makePorts();
    const a = auto({ actions: [{ id: 'x', type: 'send_email', config: { templateId: 't1' } }] });
    await runAutomation(a, event, ports);
    assert.ok(names().includes('send'));
  });

  test('runs a multi-action sequence in order', async () => {
    const { ports, names } = makePorts();
    const a = auto({ actions: [
      { id: '1', type: 'assign_round_robin', config: { pool: ['m1'] } },
      { id: '2', type: 'move_stage', config: { stageId: 's2' } },
      { id: '3', type: 'create_followup', config: { dueInHours: 24 } },
      { id: '4', type: 'send_whatsapp', config: { templateId: 't' } },
    ] });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.status, 'done');
    assert.equal(r.steps.length, 4);
    assert.deepEqual(names().filter((n) => n !== 'nextRoundRobin'), ['assign', 'moveStage', 'createFollowup', 'send']);
  });

  test('a wait action defers the remainder of the run', async () => {
    const { ports, names } = makePorts();
    const a = auto({ actions: [
      { id: '1', type: 'move_stage', config: { stageId: 's2' } },
      { id: '2', type: 'wait', config: { delayMs: 3_600_000 } },
      { id: '3', type: 'send_email', config: { templateId: 't' } },
    ] });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.status, 'deferred');
    assert.equal(r.steps.length, 2);
    assert.ok(!names().includes('send'), 'actions after a wait must not run in the same pass');
  });

  test('a deferred run resumes after the wait', async () => {
    const { ports, names } = makePorts();
    const a = auto({ actions: [
      { id: '1', type: 'move_stage', config: { stageId: 's2' } },
      { id: '2', type: 'wait', config: { delayMs: 1000 } },
      { id: '3', type: 'send_email', config: { templateId: 't' } },
    ] });
    const r = await runAutomation(a, event, ports, '2');
    assert.equal(r.status, 'done');
    assert.ok(names().includes('send'));
    assert.ok(!names().includes('moveStage'), 'already-completed actions must not repeat');
  });

  test('a failing action stops the run and is reported', async () => {
    const { ports } = makePorts({ moveStage: async () => { throw new Error('stage is locked'); } });
    const a = auto({ actions: [
      { id: '1', type: 'move_stage', config: { stageId: 's2' } },
      { id: '2', type: 'send_email', config: { templateId: 't' } },
    ] });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.status, 'failed');
    assert.match(r.error ?? '', /stage is locked/);
    assert.equal(r.steps.length, 1);
  });

  test('misconfigured actions skip with a reason instead of failing the run', async () => {
    const { ports } = makePorts();
    const a = auto({ actions: [
      { id: '1', type: 'move_stage', config: {} },
      { id: '2', type: 'assign', config: {} },
      { id: '3', type: 'add_tag', config: { tag: 'ok' } },
    ] });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.status, 'done');
    assert.equal(r.steps[0].status, 'skipped');
    assert.equal(r.steps[1].status, 'skipped');
    assert.equal(r.steps[2].status, 'done');
  });

  test('every action type is handled', async () => {
    const { ports } = makePorts();
    const types = ['assign', 'assign_round_robin', 'assign_least_loaded', 'move_stage', 'set_field',
      'add_tag', 'send_email', 'send_sms', 'send_whatsapp', 'notify_user', 'create_task',
      'create_followup', 'webhook', 'push_integration', 'meta_capi', 'branch'] as const;
    const a = auto({ actions: types.map((t, i) => ({
      id: String(i), type: t,
      config: { pool: ['m1'], membershipId: 'm1', stageId: 's1', fieldId: 'f1', value: 1,
        tag: 't', templateId: 'tpl', message: 'm', url: 'https://example.com', integrationId: 'i', eventName: 'Lead' },
    })) });
    const r = await runAutomation(a, event, ports);
    assert.equal(r.status, 'done');
    assert.equal(r.steps.length, types.length);
    assert.equal(r.steps.filter((s) => s.status === 'failed').length, 0);
  });
});

describe('the two-module split this replaces', () => {
  test('one engine handles routing and messaging for the same event', async () => {
    const { ports, names } = makePorts();
    const list = [
      auto({ id: 'route', isRouting: true, priority: 1,
        actions: [{ id: 'r', type: 'assign_round_robin', config: { pool: ['m1', 'm2'] } }] }),
      auto({ id: 'greet', priority: 10,
        actions: [{ id: 'g', type: 'send_whatsapp', config: { templateId: 'welcome' } }] }),
    ];
    const selected = applyFirstMatchForRouting(selectAutomations(list, event, catalogue));
    for (const a of selected) await runAutomation(a, event, ports);
    assert.ok(names().includes('assign'), 'routing ran');
    assert.ok(names().includes('send'), 'messaging ran');
  });
});

/* ── configured values inside an action's configuration ────────────────────── */

test('interpolateConfig substitutes at any depth', () => {
  const out = interpolateConfig(
    {
      url: 'https://hooks.example.com/{{vars.HOOK_ID}}',
      headers: { Authorization: 'Bearer {{vars.TOKEN}}' },
      tags: ['{{vars.ENV}}', 'static'],
      retries: 3,
    },
    { HOOK_ID: 'abc', TOKEN: 's3cr3t', ENV: 'prod' });
  assert.equal(out.url, 'https://hooks.example.com/abc');
  assert.equal(out.headers.Authorization, 'Bearer s3cr3t');
  assert.deepEqual(out.tags, ['prod', 'static']);
  assert.equal(out.retries, 3);
});

test('an unknown key is left as written rather than blanked', () => {
  // A webhook posted with an empty credential returns 200 from plenty of endpoints.
  // Braces in the URL fail loudly, which is the point.
  const out = interpolateConfig({ url: 'https://x/{{vars.MISSING}}' }, { OTHER: 'y' });
  assert.equal(out.url, 'https://x/{{vars.MISSING}}');
});

test('interpolateConfig is a no-op when no configuration was supplied', () => {
  assert.deepEqual(interpolateConfig({ a: '{{vars.X}}' }, undefined), { a: '{{vars.X}}' });
});

test('varsReferenced finds every key an automation reads', () => {
  const keys = varsReferenced([
    { id: 'a1', type: 'webhook', config: { url: 'https://x/{{vars.HOOK_ID}}' } },
    { id: 'a2', type: 'notify_user', config: { message: 'ping {{vars.TEAM}} {{vars.TEAM}}' } },
    { id: 'a3', type: 'add_tag', config: { tag: 'plain' } },
  ] as never);
  assert.deepEqual(keys.sort(), ['HOOK_ID', 'TEAM']);
});

describe('branch', () => {
  const branching = auto({
    actions: [{
      id: 'b1', type: 'branch', config: {
        paths: [
          { label: 'Webinar', conditions: { any: [{ all: [{ key: 'source', op: 'is', value: 'webinar' }] }] },
            actions: [{ id: 'w', type: 'send_email', config: { templateId: 'webinar-mail' } }] },
        ],
        otherwise: [{ id: 'd', type: 'send_email', config: { templateId: 'intro-mail' } }],
      },
    }],
  });

  test('runs the first path whose conditions hold', async () => {
    const { ports, calls } = makePorts();
    const r = await runAutomation(branching, { ...event, catalogue, record: { source: 'webinar' } }, ports);
    assert.equal(r.status, 'done');
    assert.deepEqual(calls.filter((c) => c.fn === 'send').map((c) => c.args[2]), ['webinar-mail']);
  });

  test('falls to the default path when none holds', async () => {
    const { ports, calls } = makePorts();
    await runAutomation(branching, { ...event, catalogue, record: { source: 'meta' } }, ports);
    assert.deepEqual(calls.filter((c) => c.fn === 'send').map((c) => c.args[2]), ['intro-mail']);
  });
});

describe('payment triggers', () => {
  const reg = auto({ trigger: 'payment_succeeded', triggerConfig: { payment_type: 'registration_fee', min_amount: 1 } });
  const pay = (paymentType: string, amount: number): TriggerEvent => ({ ...event, trigger: 'payment_succeeded', paymentType, amount });

  test('fires for the payment type it was written for', () => {
    assert.equal(selectAutomations([reg], pay('registration_fee', 500), catalogue).length, 1);
  });
  test('ignores another payment type', () => {
    assert.equal(selectAutomations([reg], pay('course_fee', 500), catalogue).length, 0);
  });
  test('ignores a payment below the minimum', () => {
    assert.equal(selectAutomations([reg], pay('registration_fee', 0), catalogue).length, 0);
  });
});
