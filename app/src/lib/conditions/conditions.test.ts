import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCatalogue, evaluateConditionSet, compileToSql, validateConditionSet,
  OPERATORS, isOperatorValid, type ConditionSet,
} from './index';

const catalogue = buildCatalogue([
  { id: '11111111-1111-4111-8111-111111111111', key: 'utm_source', label: 'UTM Source', type: 'textbox' },
  { id: '22222222-2222-4222-8222-222222222222', key: 'current_ctc', label: 'Current CTC', type: 'number' },
  { id: '33333333-3333-4333-8333-333333333333', key: 'interests', label: 'Interests', type: 'multiselect' },
]);

const lead = {
  first_name: 'Asha',
  last_name: 'Rao',
  email: 'asha@example.com',
  phone: '+919000000001',
  alternate_phone: '',
  stage: 'stage-fresh',
  sub_stage: null,
  assignee: 'member-1',
  is_reenquiry: false,
  email_verified: true,
  phone_verified: false,
  created_at: '2026-09-01T10:00:00Z',
  source: 'src-website',
  campaign: 'Diwali-2026',
  counters: {
    outgoing_answered: 4,
    outgoing_unanswered: 11,
    incoming_answered: 0,
    incoming_missed: 2,
    followups_completed: 5,
    next_follow_up_at: '2026-09-10T10:00:00Z',
    contacts_last_24h: 9,
    last_call_at: '2026-09-11T18:00:00Z',
  },
  score: { fit: 40, engagement: 120, band: 'hot' },
  data: { utm_source: 'google', current_ctc: 850000, interests: ['mba', 'finance'] },
};

const NOW = new Date('2026-09-12T12:00:00Z');
const set = (...leaves: { key: string; op: string; value?: unknown }[]): ConditionSet =>
  ({ any: [{ all: leaves as never }] });

describe('operator coverage', () => {
  test('every field kind exposes more than one operator', () => {
    for (const [kind, ops] of Object.entries(OPERATORS)) {
      assert.ok(ops.length > 1, `${kind} should expose more than one operator`);
    }
  });

  test('the gap that motivated this engine is closed', () => {
    // The system we replaced offered exactly one operator in its rules engine.
    // These are the conditions it could not express. All must now be valid.
    assert.ok(isOperatorValid('number', 'gt'));
    assert.ok(isOperatorValid('date', 'is_overdue'));
    assert.ok(isOperatorValid('text', 'contains'));
    assert.ok(isOperatorValid('reference', 'in'));
    assert.ok(isOperatorValid('text', 'is_empty'));
  });

  test('operators are rejected on the wrong kind', () => {
    assert.equal(isOperatorValid('boolean', 'contains'), false);
    assert.equal(isOperatorValid('number', 'starts_with'), false);
  });
});

describe('text operators', () => {
  test('equals is case-insensitive and trimmed', () => {
    assert.equal(evaluateConditionSet(set({ key: 'first_name', op: 'equals', value: ' ASHA ' }), lead, catalogue, NOW), true);
  });
  test('contains / not_contains', () => {
    assert.equal(evaluateConditionSet(set({ key: 'email', op: 'contains', value: 'example.com' }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'email', op: 'not_contains', value: 'competitor' }), lead, catalogue, NOW), true);
  });
  test('starts_with / ends_with', () => {
    assert.equal(evaluateConditionSet(set({ key: 'phone', op: 'starts_with', value: '+91' }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'email', op: 'ends_with', value: '.com' }), lead, catalogue, NOW), true);
  });
  test('is_empty distinguishes empty string from absent', () => {
    assert.equal(evaluateConditionSet(set({ key: 'alternate_phone', op: 'is_empty' }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'first_name', op: 'is_not_empty' }), lead, catalogue, NOW), true);
  });
});

describe('number operators', () => {
  test('comparisons', () => {
    assert.equal(evaluateConditionSet(set({ key: 'counters.followups_completed', op: 'gt', value: 3 }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'counters.followups_completed', op: 'lt', value: 3 }), lead, catalogue, NOW), false);
    assert.equal(evaluateConditionSet(set({ key: 'score.engagement', op: 'gte', value: 120 }), lead, catalogue, NOW), true);
  });
  test('between', () => {
    assert.equal(evaluateConditionSet(set({ key: 'score.fit', op: 'between', value: [30, 50] }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'score.fit', op: 'between', value: [50, 90] }), lead, catalogue, NOW), false);
  });
  test('custom numeric field through the JSONB path', () => {
    assert.equal(evaluateConditionSet(set({ key: 'data.current_ctc', op: 'gt', value: 500000 }), lead, catalogue, NOW), true);
  });
});

describe('multi-select containment', () => {
  // These three operators were never exercised, which is how compileToSql came to emit
  // a jsonb operator against a text expression: ?| is not defined for text, so every
  // has_* condition on a custom multi-select raised a database error at query time.
  const cases: [string, unknown, boolean][] = [
    ['has_any', ['finance', 'law'], true],
    ['has_any', ['law', 'medicine'], false],
    ['has_all', ['mba', 'finance'], true],
    ['has_all', ['mba', 'law'], false],
    ['has_none', ['law', 'medicine'], true],
    ['has_none', ['mba'], false],
  ];
  for (const [op, value, expected] of cases) {
    test(`${op} ${JSON.stringify(value)} → ${expected}`, () => {
      assert.equal(
        evaluateConditionSet(set({ key: 'data.interests', op: op as never, value }), lead, catalogue, NOW),
        expected,
      );
    });
  }

  test('compiles to the jsonb form, not the text extraction', () => {
    const { sql } = compileToSql(set({ key: 'data.interests', op: 'has_any', value: ['mba'] }), catalogue);
    assert.ok(sql.includes("l.data->'33333333-3333-4333-8333-333333333333'"), sql);
    assert.ok(!/->>'33333333[^']*'\)? \?\|/.test(sql), `text extraction used with a jsonb operator: ${sql}`);
  });

  test('a field id that is not a uuid is refused, not interpolated', () => {
    const evil = buildCatalogue([{ id: "x' OR '1'='1", key: 'evil', label: 'Evil', type: 'textbox' }]);
    assert.equal(evil.has('data.evil'), false);
  });
});

describe('date operators', () => {
  test('is_overdue compares against now', () => {
    assert.equal(evaluateConditionSet(set({ key: 'counters.next_follow_up_at', op: 'is_overdue' }), lead, catalogue, NOW), true);
  });
  test('in_last_days', () => {
    assert.equal(evaluateConditionSet(set({ key: 'counters.last_call_at', op: 'in_last_days', value: 2 }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'created_at', op: 'in_last_days', value: 3 }), lead, catalogue, NOW), false);
  });
  test('before / after', () => {
    assert.equal(evaluateConditionSet(set({ key: 'created_at', op: 'before', value: '2026-09-05T00:00:00Z' }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'created_at', op: 'after', value: '2026-09-05T00:00:00Z' }), lead, catalogue, NOW), false);
  });
});

describe('boolean and reference operators', () => {
  test('is_true / is_false', () => {
    assert.equal(evaluateConditionSet(set({ key: 'email_verified', op: 'is_true' }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'phone_verified', op: 'is_false' }), lead, catalogue, NOW), true);
  });
  test('reference in / not_in', () => {
    assert.equal(evaluateConditionSet(set({ key: 'stage', op: 'in', value: ['stage-fresh', 'stage-callback'] }), lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(set({ key: 'stage', op: 'not_in', value: ['stage-negative'] }), lead, catalogue, NOW), true);
  });
});

describe('DNF structure', () => {
  test('AND within a group', () => {
    const s: ConditionSet = { any: [{ all: [
      { key: 'counters.followups_completed', op: 'gt', value: 3 },
      { key: 'counters.next_follow_up_at', op: 'is_overdue' },
    ] as never }] };
    assert.equal(evaluateConditionSet(s, lead, catalogue, NOW), true);
  });

  test('a single failing leaf fails the group', () => {
    const s: ConditionSet = { any: [{ all: [
      { key: 'counters.followups_completed', op: 'gt', value: 3 },
      { key: 'first_name', op: 'equals', value: 'Someone Else' },
    ] as never }] };
    assert.equal(evaluateConditionSet(s, lead, catalogue, NOW), false);
  });

  test('OR across groups', () => {
    const s: ConditionSet = { any: [
      { all: [{ key: 'first_name', op: 'equals', value: 'Nobody' }] as never },
      { all: [{ key: 'source', op: 'is', value: 'src-website' }] as never },
    ] };
    assert.equal(evaluateConditionSet(s, lead, catalogue, NOW), true);
  });

  test('an empty set matches everything', () => {
    assert.equal(evaluateConditionSet({ any: [] }, lead, catalogue, NOW), true);
    assert.equal(evaluateConditionSet(null, lead, catalogue, NOW), true);
  });
});

describe('the real-world rules the old engine could not express', () => {
  const cases: { name: string; set: ConditionSet; expected: boolean }[] = [
    {
      name: 'over-contacted lead (>8 contacts in 24h)',
      set: set({ key: 'counters.contacts_last_24h', op: 'gt', value: 8 }),
      expected: true,
    },
    {
      name: 'chased repeatedly but never answered',
      set: { any: [{ all: [
        { key: 'counters.outgoing_unanswered', op: 'gte', value: 10 },
        { key: 'counters.incoming_answered', op: 'eq', value: 0 },
      ] as never }] },
      expected: true,
    },
    {
      name: 'overdue follow-up on an engaged lead',
      set: { any: [{ all: [
        { key: 'counters.next_follow_up_at', op: 'is_overdue' },
        { key: 'score.engagement', op: 'gt', value: 100 },
      ] as never }] },
      expected: true,
    },
    {
      name: 'no email on file',
      set: set({ key: 'email', op: 'is_empty' }),
      expected: false,
    },
  ];
  for (const c of cases) {
    test(c.name, () => {
      assert.equal(evaluateConditionSet(c.set, lead, catalogue, NOW), c.expected);
    });
  }
});

describe('SQL compilation', () => {
  test('binds every value, interpolates none', () => {
    const { sql, params } = compileToSql(
      set({ key: 'first_name', op: 'equals', value: "Rob'; DROP TABLE leads;--" }),
      catalogue,
    );
    assert.ok(!sql.includes('DROP TABLE'), 'value must not appear in the SQL string');
    assert.equal(params.length, 1);
    assert.equal(params[0], "Rob'; DROP TABLE leads;--");
  });

  test('unknown keys are dropped, not interpolated', () => {
    const { sql } = compileToSql(set({ key: 'l.id; DELETE FROM leads', op: 'equals', value: 'x' }), catalogue);
    assert.equal(sql, 'TRUE');
  });

  test('escapes LIKE wildcards in contains', () => {
    const { params } = compileToSql(set({ key: 'email', op: 'contains', value: '100%_x' }), catalogue);
    assert.equal(params[0], '%100\\%\\_x%');
  });

  test('DNF renders as OR of AND groups', () => {
    const s: ConditionSet = { any: [
      { all: [{ key: 'stage', op: 'is', value: 'a' }, { key: 'score.fit', op: 'gt', value: 10 }] as never },
      { all: [{ key: 'source', op: 'is', value: 'b' }] as never },
    ] };
    const { sql, params } = compileToSql(s, catalogue);
    assert.match(sql, / OR /);
    assert.match(sql, / AND /);
    assert.equal(params.length, 3);
  });

  test('placeholders are sequential and offsettable', () => {
    const s: ConditionSet = { any: [{ all: [
      { key: 'first_name', op: 'equals', value: 'a' },
      { key: 'last_name', op: 'equals', value: 'b' },
    ] as never }] };
    const { sql } = compileToSql(s, catalogue, 5);
    assert.match(sql, /\$5/);
    assert.match(sql, /\$6/);
  });

  test('empty set compiles to TRUE', () => {
    assert.equal(compileToSql({ any: [] }, catalogue).sql, 'TRUE');
  });

  test('every supported operator compiles to something', () => {
    const samples: [string, string, unknown][] = [
      ['first_name', 'equals', 'x'], ['first_name', 'not_equals', 'x'],
      ['first_name', 'contains', 'x'], ['first_name', 'not_contains', 'x'],
      ['first_name', 'starts_with', 'x'], ['first_name', 'ends_with', 'x'],
      ['first_name', 'is_empty', undefined], ['first_name', 'is_not_empty', undefined],
      ['stage', 'in', ['a', 'b']], ['stage', 'not_in', ['a']],
      ['score.fit', 'eq', 1], ['score.fit', 'neq', 1], ['score.fit', 'gt', 1],
      ['score.fit', 'gte', 1], ['score.fit', 'lt', 1], ['score.fit', 'lte', 1],
      ['score.fit', 'between', [1, 2]],
      ['email_verified', 'is_true', undefined], ['email_verified', 'is_false', undefined],
      ['created_at', 'on', '2026-01-01'], ['created_at', 'before', '2026-01-01'],
      ['created_at', 'after', '2026-01-01'], ['created_at', 'between', ['2026-01-01', '2026-02-01']],
      ['created_at', 'is_overdue', undefined],
      ['created_at', 'in_last_days', 7], ['created_at', 'in_next_days', 7],
    ];
    for (const [key, op, value] of samples) {
      const { sql } = compileToSql(set({ key, op, value }), catalogue);
      assert.notEqual(sql, 'TRUE', `${key} ${op} should compile`);
    }
  });
});

describe('validation', () => {
  test('rejects an unknown field', () => {
    const issues = validateConditionSet(set({ key: 'nope', op: 'equals', value: 'x' }), catalogue);
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /Unknown field/);
  });
  test('rejects an operator that does not fit the kind', () => {
    const issues = validateConditionSet(set({ key: 'email_verified', op: 'contains', value: 'x' }), catalogue);
    assert.match(issues[0].message, /not valid for boolean/);
  });
  test('requires a value where the operator needs one', () => {
    const issues = validateConditionSet(set({ key: 'first_name', op: 'equals' }), catalogue);
    assert.match(issues[0].message, /requires a value/);
  });
  test('rejects a value where the operator takes none', () => {
    const issues = validateConditionSet(set({ key: 'first_name', op: 'is_empty', value: 'x' }), catalogue);
    assert.match(issues[0].message, /does not take a value/);
  });
  test('between must be a pair', () => {
    const issues = validateConditionSet(set({ key: 'score.fit', op: 'between', value: [1] }), catalogue);
    assert.match(issues[0].message, /two-element/);
  });
  test('a valid set produces no issues', () => {
    const issues = validateConditionSet(
      { any: [{ all: [
        { key: 'score.engagement', op: 'gt', value: 50 },
        { key: 'counters.next_follow_up_at', op: 'is_overdue' },
      ] as never }] },
      catalogue,
    );
    assert.deepEqual(issues, []);
  });
});
