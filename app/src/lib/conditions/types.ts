/**
 * The one condition language.
 *
 * The system we replaced had three separate condition builders with different
 * operator sets: the Advanced Filters drawer supported ten operators, the Rules
 * engine supported exactly one (`Equal To`), and report filters supported a fixed
 * parameter list. The capability existed and was simply never shared.
 *
 * This module is the single implementation. Saved views, routing rules, automation
 * triggers, segments and report definitions all speak it, and it compiles to SQL
 * and evaluates in memory from the same definition.
 */

export type FieldKind =
  | 'text' | 'number' | 'date' | 'boolean' | 'reference' | 'multi_reference';

/** Operators, grouped by the field kinds they are valid for. */
export const OPERATORS = {
  text: [
    'equals', 'not_equals', 'contains', 'not_contains',
    'starts_with', 'ends_with', 'in', 'not_in', 'is_empty', 'is_not_empty',
  ],
  number: [
    'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'not_in',
    'is_empty', 'is_not_empty',
  ],
  date: [
    'on', 'before', 'after', 'between',
    'in_last_days', 'in_next_days', 'is_overdue', 'is_empty', 'is_not_empty',
  ],
  boolean: ['is_true', 'is_false'],
  reference: ['is', 'is_not', 'in', 'not_in', 'is_empty', 'is_not_empty'],
  multi_reference: ['has_any', 'has_all', 'has_none', 'is_empty', 'is_not_empty'],
} as const satisfies Record<FieldKind, readonly string[]>;

export type Operator = (typeof OPERATORS)[FieldKind][number];

/** Operators that take no value. */
export const NULLARY_OPERATORS = new Set([
  'is_empty', 'is_not_empty', 'is_true', 'is_false', 'is_overdue',
]);

/** Operators whose value is a two-element tuple. */
export const RANGE_OPERATORS = new Set(['between']);

/** Operators whose value is an array. */
export const LIST_OPERATORS = new Set([
  'in', 'not_in', 'has_any', 'has_all', 'has_none',
]);

export interface ConditionLeaf {
  /** A key from the field catalogue, e.g. "stage", "data.utm_source", "counters.outgoing_answered". */
  key: string;
  op: Operator;
  value?: unknown;
}

export interface ConditionGroup {
  /** Conjunction — every leaf must match. */
  all: ConditionLeaf[];
}

/** Disjunctive normal form: OR of AND-groups. Matches the UI exactly. */
export interface ConditionSet {
  any: ConditionGroup[];
}

/** One entry in the catalogue of things a condition may be written against. */
export interface FieldDescriptor {
  key: string;
  label: string;
  kind: FieldKind;
  /** SQL source: a column expression, or a JSONB path. */
  /**
   * `expr` yields text and serves every scalar operator. `jsonExpr` is the same value
   * left as jsonb, which the containment operators (?| / ?&) require — those are jsonb
   * operators and are not defined against text.
   */
  sql: { expr: string; jsonb?: boolean; jsonExpr?: string };
  /** For reference kinds: where the UI should fetch options from. */
  optionsSource?: string;
  group: string;
}

export const EMPTY_CONDITION_SET: ConditionSet = { any: [] };

export function operatorsFor(kind: FieldKind): readonly string[] {
  return OPERATORS[kind];
}

export function isOperatorValid(kind: FieldKind, op: string): boolean {
  return (OPERATORS[kind] as readonly string[]).includes(op);
}

/** Human-readable operator labels for the UI. */
export const OPERATOR_LABELS: Record<string, string> = {
  equals: 'Equals', not_equals: 'Not equals',
  contains: 'Contains', not_contains: 'Does not contain',
  starts_with: 'Starts with', ends_with: 'Ends with',
  in: 'Is any of', not_in: 'Is none of',
  is_empty: 'Is empty', is_not_empty: 'Is not empty',
  eq: 'Equals', neq: 'Not equals',
  gt: 'Greater than', gte: 'At least', lt: 'Less than', lte: 'At most',
  between: 'Between',
  on: 'On', before: 'Before', after: 'After',
  in_last_days: 'In the last (days)', in_next_days: 'In the next (days)',
  is_overdue: 'Is overdue',
  is_true: 'Is true', is_false: 'Is false',
  is: 'Is', is_not: 'Is not',
  has_any: 'Has any of', has_all: 'Has all of', has_none: 'Has none of',
};
