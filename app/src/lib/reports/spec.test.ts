import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileReport, validateSpec, reportCatalogue, describeSpec, MAX_ROWS,
  type ReportSpec,
} from './spec';
import { buildCatalogue } from '@/lib/conditions';

// A real uuid: the catalogue refuses a custom field whose id is not one, because
// the id becomes part of a jsonb path expression rather than a bound value.
const FIELD_ID = '11111111-2222-3333-4444-555555555555';
const lead = buildCatalogue([
  { id: FIELD_ID, key: 'profession', label: 'Profession', type: 'select' },
]);
const cat = (ds: 'leads' | 'activities' | 'payments' | 'applications' | 'followups' = 'leads') =>
  reportCatalogue(ds, lead);

const ORG = '00000000-0000-0000-0000-0000000000aa';

const spec = (over: Partial<ReportSpec> = {}): ReportSpec => ({
  dataset: 'leads',
  measures: [{ agg: 'count', label: 'Leads' }],
  dimensions: [{ key: 'stage_name', label: 'Stage' }],
  filters: null,
  windowDays: null,
  orderBy: null,
  limit: 500,
  ...over,
});

/* ── validation: the mistakes that make a report quietly wrong ───────────── */

test('a dimension the dataset cannot reach is refused by name', () => {
  const issues = validateSpec(spec({ dimensions: [{ key: 'payment.status', label: 'x' }] }), cat('leads'));
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /payment\.status/);
});

test('the same dimension is accepted on the dataset that has it', () => {
  assert.deepEqual(
    validateSpec(spec({ dataset: 'payments', dimensions: [{ key: 'payment.status', label: 'x' }] }), cat('payments')),
    []);
});

test('a report with no measure is refused', () => {
  const issues = validateSpec(spec({ measures: [] }), cat());
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /at least one/);
});

test('totalling a text column is refused', () => {
  const issues = validateSpec(
    spec({ measures: [{ agg: 'sum', key: 'first_name', label: 'x' }] }), cat());
  assert.match(issues[0].message, /not a number/);
});

test('bucketing a non-date is refused', () => {
  const issues = validateSpec(
    spec({ dimensions: [{ key: 'stage_name', label: 'Stage', bucket: 'month' }] }), cat());
  assert.match(issues[0].message, /not a date/);
});

test('a drill-down target that is not on the dataset is refused', () => {
  const issues = validateSpec(
    spec({ dimensions: [{ key: 'stage_name', label: 'Stage', drillInto: ['nope'] }] }), cat());
  assert.match(issues[0].message, /cannot drill into/);
});

test('a sort column outside the report is refused', () => {
  const issues = validateSpec(spec({ orderBy: { index: 9, dir: 'desc' } }), cat());
  assert.match(issues[0].message, /not one of this report/);
});

/* ── compilation: shape, binding, and the things that must never interpolate ─ */

test('every literal is bound, never interpolated', () => {
  const c = compileReport(
    spec({
      windowDays: 30,
      filters: { any: [{ all: [{ key: 'first_name', op: 'equals', value: "Robert'); DROP TABLE leads;--" }] }] },
    }),
    cat(), ORG);
  assert.equal(c.sql.includes('DROP TABLE'), false);
  assert.ok(c.params.includes("Robert'); DROP TABLE leads;--"));
  assert.equal(c.params[0], ORG);
});

test('the organisation is always the first predicate', () => {
  const c = compileReport(spec(), cat(), ORG);
  assert.match(c.sql, /WHERE l\.organization_id = \$1/);
});

test('a bucket reaches SQL only from the enum, never from user text', () => {
  const c = compileReport(
    spec({ dimensions: [{ key: 'created_at', label: 'Month', bucket: 'month' }] }), cat(), ORG);
  assert.ok(c.sql.includes("date_trunc('month'"));
});

test('the scope predicate is re-based onto this statement\'s numbering', () => {
  // The scope compiles with its own $1; concatenated blindly it would collide with
  // the organisation id and silently filter on the wrong value.
  const c = compileReport(spec(), cat(), ORG, { sql: 'l.assignee_id = $1', params: ['mem-1'] });
  assert.equal(c.sql.includes('l.assignee_id = $1'), false);
  assert.match(c.sql, /l\.assignee_id = \$2/);
  assert.deepEqual(c.params, [ORG, 'mem-1']);
});

test('scope and a filter do not collide with each other either', () => {
  const c = compileReport(
    spec({ filters: { any: [{ all: [{ key: 'first_name', op: 'equals', value: 'Priya' }] }] } }),
    cat(), ORG, { sql: 'l.assignee_id = $1', params: ['mem-1'] });
  assert.deepEqual(c.params, [ORG, 'mem-1', 'Priya']);
  // Three distinct placeholders, each used once.
  const used = [...c.sql.matchAll(/\$(\d+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), ['1', '2', '3']);
});

test('columns come back in the order the SELECT produces them', () => {
  const c = compileReport(
    spec({
      dimensions: [{ key: 'stage_name', label: 'Stage' }, { key: 'source_name', label: 'Source' }],
      measures: [{ agg: 'count', label: 'Leads' }, { agg: 'avg', key: 'score.engagement', label: 'Engagement' }],
    }), cat(), ORG);
  assert.deepEqual(c.columns.map((x) => x.label), ['Stage', 'Source', 'Leads', 'Engagement']);
  assert.deepEqual(c.columns.map((x) => x.role), ['dimension', 'dimension', 'metric', 'metric']);
});

test('grouping covers every dimension and no measure', () => {
  const c = compileReport(
    spec({ dimensions: [{ key: 'stage_name', label: 'Stage' }, { key: 'source_name', label: 'Source' }] }),
    cat(), ORG);
  assert.match(c.sql, /GROUP BY st\.name, src\.name/);
  assert.equal(c.sql.includes('GROUP BY count'), false);
});

test('a report with no dimensions is one total row and no GROUP BY', () => {
  const c = compileReport(spec({ dimensions: [] }), cat(), ORG);
  assert.equal(c.sql.includes('GROUP BY'), false);
});

test('the row limit is clamped however large the definition asks', () => {
  const c = compileReport(spec({ limit: 10_000_000 }), cat(), ORG);
  assert.ok(c.sql.includes(`LIMIT ${MAX_ROWS}`));
});

test('a limit below one is raised rather than producing an empty report', () => {
  const c = compileReport(spec({ limit: 0 }), cat(), ORG);
  assert.ok(c.sql.includes('LIMIT 1'));
});

test('a custom field is addressed by immutable id, not by its label', () => {
  // Relabelling a field must not change what a saved report measures, which is the
  // whole reason the key is immutable and the expression carries the id.
  const c = compileReport(
    spec({ dimensions: [{ key: 'data.profession', label: 'Profession' }] }), cat(), ORG);
  assert.ok(c.sql.includes(FIELD_ID), c.sql);
  assert.equal(c.sql.includes('Profession'), false);
});

/* ── the readback: the verification step the original never had ──────────── */

test('the readback describes the report in words, not identifiers', () => {
  const words = describeSpec(
    spec({
      dimensions: [{ key: 'assignee_name', label: 'Counsellor' }],
      measures: [{ agg: 'count', label: 'Leads' }],
      windowDays: 30,
    }), cat());
  assert.match(words, /number of rows/);
  assert.match(words, /counsellor/i);
  assert.match(words, /last 30 days/);
  assert.equal(/uuid|\$1|st\.name/.test(words), false);
});

test('the readback names the filter, so a mismatch with the intent is visible', () => {
  const words = describeSpec(
    spec({ filters: { any: [{ all: [{ key: 'stage', op: 'is', value: 'converted' }] }] } }), cat());
  assert.match(words, /where stage is/i);
});

test('a report over all time says so rather than leaving it unsaid', () => {
  assert.match(describeSpec(spec(), cat()), /over all time/);
});
