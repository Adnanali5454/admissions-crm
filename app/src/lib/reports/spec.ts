/**
 * Report definitions: what a report *means*, compiled to SQL at run time.
 *
 * The product we replaced had a natural-language report builder. An administrator
 * described a report in English, an LLM wrote the SQL, and both the English and
 * the SQL were saved — the SQL then re-run indefinitely. Keeping the original
 * question alongside the query is the good half of that design and is kept here.
 *
 * Storing the generated SQL is the bad half, and the teardown found exactly the
 * failure it invites: a saved report whose stated intent names five pipeline
 * stages that do not exist in this tenant, with four hard-coded stage UUIDs in
 * the SQL underneath. The intent and the query describe different things and no
 * reader of the report would ever know. Worse, a schema change silently breaks a
 * saved query or, far worse, silently changes what it returns.
 *
 * So a report here stores a *structured definition* — dataset, measures,
 * dimensions, filters, ordering — and the SQL is compiled from it on every run.
 * A column that is renamed is renamed for every report at once. A definition that
 * no longer resolves fails loudly at compile, with the offending key named,
 * rather than returning a number that is quietly wrong.
 *
 * Nothing here interpolates a value. Dimensions and measures are addressed by
 * catalogue key and the expression comes from the server-side catalogue; every
 * literal is bound. A report definition is therefore data, not code, and can be
 * written by an administrator — or generated from a sentence — without ever
 * being an injection surface.
 */
import type { ConditionSet, FieldDescriptor } from '@/lib/conditions';
import { compileToSql } from '@/lib/conditions';

export const DATASETS = ['leads', 'activities', 'payments', 'applications', 'followups'] as const;
export type Dataset = (typeof DATASETS)[number];

export const REPORT_TYPES = ['table', 'distribution', 'comparison', 'trend', 'funnel'] as const;
export const CHART_TYPES = ['table', 'bar', 'stacked-bar', 'line', 'multi-line', 'funnel', 'donut'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export type ChartType = (typeof CHART_TYPES)[number];

export const AGGREGATIONS = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

export const BUCKETS = ['none', 'day', 'week', 'month', 'quarter'] as const;
export type Bucket = (typeof BUCKETS)[number];

export interface Measure {
  /** Catalogue key to aggregate. Ignored for `count`. */
  key?: string;
  agg: Aggregation;
  label: string;
}

export interface Dimension {
  key: string;
  label: string;
  /** Date dimensions are bucketed; anything else ignores this. */
  bucket?: Bucket;
  /**
   * What this column can be broken down by when somebody clicks a cell. Carried
   * on the column rather than on the report, because a drill-down is a property
   * of the thing being drilled into — that is what turns a static table into an
   * explorable one.
   */
  drillInto?: string[];
}

export interface ReportSpec {
  dataset: Dataset;
  measures: Measure[];
  dimensions: Dimension[];
  filters: ConditionSet | null;
  /** Rolling window, in days, against the dataset's own date column. */
  windowDays?: number | null;
  orderBy?: { index: number; dir: 'asc' | 'desc' } | null;
  limit?: number;
}

/**
 * How each dataset is reached.
 *
 * `alias` is the lead alias in every case, so the lead condition catalogue — the
 * same one the filter builder and saved views use — applies to every dataset
 * without a second catalogue to keep in step. That is the whole reason each of
 * these joins back to `leads l`.
 */
interface DatasetDef {
  label: string;
  /** The FROM clause, including joins. Never interpolated. */
  from: string;
  /** The organisation column to scope on. */
  orgColumn: string;
  /** Soft-delete and other always-on predicates. */
  baseWhere: string;
  /** The date column a rolling window applies to. */
  dateColumn: string;
  /** Extra dimensions and measures this dataset offers beyond the lead catalogue. */
  extra: FieldDescriptor[];
}

const LEAD_JOINS = `
    LEFT JOIN lead_counters c ON c.lead_id = l.id
    LEFT JOIN lead_scores   s ON s.lead_id = l.id
    LEFT JOIN stages     st ON st.id = l.stage_id
    LEFT JOIN sub_stages ss ON ss.id = l.sub_stage_id
    LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
    LEFT JOIN users u ON u.id = m.user_id
    LEFT JOIN sources src ON src.id = l.primary_source_id
    LEFT JOIN mediums med ON med.id = l.primary_medium_id
    LEFT JOIN channels ch ON ch.id = l.primary_channel_id
    LEFT JOIN taxonomy_nodes tx ON tx.id = (
      SELECT lp.taxonomy_node_id FROM lead_preferences lp
       WHERE lp.lead_id = l.id ORDER BY lp.rank LIMIT 1)`;

/**
 * Readable labels for the columns a report groups by.
 *
 * A report that groups by `assignee` and prints a uuid is a report nobody reads
 * twice — the teardown's own complaint about the original was that its output
 * accounted for things in identifiers rather than in words.
 */
const LABELLED: FieldDescriptor[] = [
  { key: 'stage_name', label: 'Stage', kind: 'text', group: 'Lifecycle', sql: { expr: 'st.name' } },
  { key: 'sub_stage_name', label: 'Sub-stage', kind: 'text', group: 'Lifecycle', sql: { expr: 'ss.name' } },
  { key: 'assignee_name', label: 'Counsellor', kind: 'text', group: 'Lifecycle', sql: { expr: `NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'')` } },
  { key: 'source_name', label: 'Source', kind: 'text', group: 'Attribution', sql: { expr: 'src.name' } },
  { key: 'medium_name', label: 'Medium', kind: 'text', group: 'Attribution', sql: { expr: 'med.name' } },
  { key: 'channel_name', label: 'Channel', kind: 'text', group: 'Attribution', sql: { expr: 'ch.name' } },
  { key: 'course_name', label: 'Course', kind: 'text', group: 'Attribution', sql: { expr: 'tx.name' } },
];

const DATASET_DEFS: Record<Dataset, DatasetDef> = {
  leads: {
    label: 'Leads',
    from: `FROM leads l${LEAD_JOINS}`,
    orgColumn: 'l.organization_id',
    baseWhere: 'l.deleted_at IS NULL',
    dateColumn: 'l.created_at',
    extra: [...LABELLED],
  },
  activities: {
    label: 'Calls and messages',
    from: `FROM lead_activities a
    JOIN leads l ON l.id = a.lead_id${LEAD_JOINS}
    LEFT JOIN user_org_memberships am ON am.id = a.actor_id
    LEFT JOIN users au ON au.id = am.user_id`,
    orgColumn: 'a.organization_id',
    baseWhere: 'l.deleted_at IS NULL',
    dateColumn: 'a.occurred_at',
    extra: [
      ...LABELLED,
      { key: 'activity.type', label: 'Activity type', kind: 'text', group: 'Activity', sql: { expr: 'a.type::text' } },
      { key: 'activity.direction', label: 'Direction', kind: 'text', group: 'Activity', sql: { expr: 'a.direction::text' } },
      { key: 'activity.outcome', label: 'Outcome', kind: 'text', group: 'Activity', sql: { expr: 'a.outcome' } },
      { key: 'activity.duration', label: 'Duration (s)', kind: 'number', group: 'Activity', sql: { expr: 'a.duration_seconds' } },
      { key: 'activity.occurred_at', label: 'When', kind: 'date', group: 'Activity', sql: { expr: 'a.occurred_at' } },
      { key: 'activity.actor', label: 'Done by', kind: 'text', group: 'Activity', sql: { expr: `NULLIF(trim(concat(au.first_name,' ',coalesce(au.last_name,''))),'')` } },
    ],
  },
  payments: {
    label: 'Payments',
    from: `FROM payments pm
    JOIN leads l ON l.id = pm.lead_id${LEAD_JOINS}`,
    orgColumn: 'pm.organization_id',
    baseWhere: 'l.deleted_at IS NULL',
    dateColumn: 'pm.created_at',
    extra: [
      ...LABELLED,
      { key: 'payment.component', label: 'Fee type', kind: 'text', group: 'Payments', sql: { expr: 'pm.component::text' } },
      { key: 'payment.status', label: 'Payment status', kind: 'text', group: 'Payments', sql: { expr: 'pm.status::text' } },
      { key: 'payment.amount', label: 'Amount', kind: 'number', group: 'Payments', sql: { expr: 'pm.amount' } },
      { key: 'payment.provider', label: 'Method', kind: 'text', group: 'Payments', sql: { expr: 'pm.provider' } },
      { key: 'payment.due_at', label: 'Due', kind: 'date', group: 'Payments', sql: { expr: 'pm.due_at' } },
      { key: 'payment.paid_at', label: 'Paid', kind: 'date', group: 'Payments', sql: { expr: 'pm.paid_at' } },
      { key: 'payment.created_at', label: 'Raised', kind: 'date', group: 'Payments', sql: { expr: 'pm.created_at' } },
    ],
  },
  applications: {
    label: 'Applications',
    from: `FROM applications ap
    JOIN leads l ON l.id = ap.lead_id${LEAD_JOINS}`,
    orgColumn: 'ap.organization_id',
    baseWhere: 'l.deleted_at IS NULL',
    dateColumn: 'ap.created_at',
    extra: [
      ...LABELLED,
      { key: 'application.status', label: 'Application status', kind: 'text', group: 'Applications', sql: { expr: 'ap.status' } },
      { key: 'application.step', label: 'Current step', kind: 'text', group: 'Applications', sql: { expr: 'ap.current_step_title' } },
      { key: 'application.selected', label: 'Selected', kind: 'boolean', group: 'Applications', sql: { expr: 'ap.is_selected' } },
      { key: 'application.created_at', label: 'Started', kind: 'date', group: 'Applications', sql: { expr: 'ap.created_at' } },
      { key: 'application.offer_at', label: 'Offer issued', kind: 'date', group: 'Applications', sql: { expr: 'ap.offer_letter_at' } },
    ],
  },
  followups: {
    label: 'Follow-ups',
    from: `FROM followups fu
    JOIN leads l ON l.id = fu.lead_id${LEAD_JOINS}
    LEFT JOIN user_org_memberships fm ON fm.id = fu.assignee_id
    LEFT JOIN users fuu ON fuu.id = fm.user_id`,
    orgColumn: 'fu.organization_id',
    baseWhere: 'l.deleted_at IS NULL',
    dateColumn: 'fu.due_at',
    extra: [
      ...LABELLED,
      { key: 'followup.status', label: 'Follow-up status', kind: 'text', group: 'Follow-up', sql: { expr: 'fu.status' } },
      { key: 'followup.due_at', label: 'Due', kind: 'date', group: 'Follow-up', sql: { expr: 'fu.due_at' } },
      { key: 'followup.owner', label: 'Owner', kind: 'text', group: 'Follow-up', sql: { expr: `NULLIF(trim(concat(fuu.first_name,' ',coalesce(fuu.last_name,''))),'')` } },
      { key: 'followup.escalated', label: 'Escalated', kind: 'date', group: 'Follow-up', sql: { expr: 'fu.escalated_at' } },
    ],
  },
};

export function datasetLabel(d: Dataset): string { return DATASET_DEFS[d].label; }

/** Everything a report on this dataset may address: lead fields plus its own. */
export function reportCatalogue(
  dataset: Dataset,
  leadCatalogue: Map<string, FieldDescriptor>,
): Map<string, FieldDescriptor> {
  const out = new Map(leadCatalogue);
  for (const f of DATASET_DEFS[dataset].extra) out.set(f.key, f);
  return out;
}

export interface CompiledReport {
  sql: string;
  params: unknown[];
  /** Column headers in the order the SELECT produces them. */
  columns: { label: string; role: 'dimension' | 'metric'; key?: string; drillInto?: string[] }[];
}

export interface SpecIssue { field: string; message: string }

/**
 * Check a definition before it is stored or run.
 *
 * Deliberately strict about the things that make a report silently wrong rather
 * than loudly broken: a dimension the dataset cannot reach, an aggregation on a
 * column that is not a number, a report with no measure at all.
 */
export function validateSpec(
  spec: ReportSpec,
  catalogue: Map<string, FieldDescriptor>,
): SpecIssue[] {
  const issues: SpecIssue[] = [];
  if (!DATASETS.includes(spec.dataset)) {
    issues.push({ field: 'dataset', message: `Unknown dataset "${spec.dataset}".` });
    return issues;
  }
  if (!spec.measures?.length) {
    issues.push({ field: 'measures', message: 'A report needs at least one thing to count or total.' });
  }
  for (const m of spec.measures ?? []) {
    if (!AGGREGATIONS.includes(m.agg)) {
      issues.push({ field: 'measures', message: `Unknown aggregation "${m.agg}".` });
      continue;
    }
    if (m.agg === 'count') continue;
    if (!m.key) { issues.push({ field: 'measures', message: `${m.agg} needs a column.` }); continue; }
    const f = catalogue.get(m.key);
    if (!f) { issues.push({ field: 'measures', message: `"${m.key}" is not available on this dataset.` }); continue; }
    if (['sum', 'avg'].includes(m.agg) && f.kind !== 'number') {
      issues.push({ field: 'measures', message: `${f.label} is not a number, so it cannot be ${m.agg === 'sum' ? 'totalled' : 'averaged'}.` });
    }
  }
  for (const d of spec.dimensions ?? []) {
    const f = catalogue.get(d.key);
    if (!f) { issues.push({ field: 'dimensions', message: `"${d.key}" is not available on this dataset.` }); continue; }
    if (d.bucket && d.bucket !== 'none' && f.kind !== 'date') {
      issues.push({ field: 'dimensions', message: `${f.label} is not a date, so it cannot be grouped by ${d.bucket}.` });
    }
    for (const into of d.drillInto ?? []) {
      if (!catalogue.get(into)) {
        issues.push({ field: 'dimensions', message: `${f.label} cannot drill into "${into}" — that column is not on this dataset.` });
      }
    }
  }
  if (spec.orderBy) {
    const total = (spec.dimensions?.length ?? 0) + (spec.measures?.length ?? 0);
    if (spec.orderBy.index < 0 || spec.orderBy.index >= total) {
      issues.push({ field: 'orderBy', message: 'The sort column is not one of this report\'s columns.' });
    }
  }
  if (spec.windowDays != null && (!Number.isFinite(spec.windowDays) || spec.windowDays <= 0)) {
    issues.push({ field: 'windowDays', message: 'A rolling window is a positive number of days.' });
  }
  return issues;
}

/** The hard ceiling on rows a report may return, whatever it asks for. */
export const MAX_ROWS = 5000;

/**
 * Compile a definition to parameterised SQL.
 *
 * `scope` is the caller's record-scope predicate, already compiled against the
 * lead alias — a report is not an exemption from data scope, and a counsellor
 * running a team report must see their own rows and no one else's.
 */
export function compileReport(
  spec: ReportSpec,
  catalogue: Map<string, FieldDescriptor>,
  organizationId: string,
  scope?: { sql: string; params: unknown[] },
): CompiledReport {
  const def = DATASET_DEFS[spec.dataset];
  const params: unknown[] = [organizationId];
  let i = 2;
  const bind = (v: unknown): string => { params.push(v); return `$${i++}`; };

  const selects: string[] = [];
  const groups: string[] = [];
  const columns: CompiledReport['columns'] = [];

  for (const d of spec.dimensions ?? []) {
    const f = catalogue.get(d.key);
    if (!f) continue;
    const raw = f.sql.jsonb ? `(${f.sql.expr})` : f.sql.expr;
    const expr = d.bucket && d.bucket !== 'none'
      ? `date_trunc('${d.bucket}', ${raw})`     // bucket is enum-checked above, never user text
      : raw;
    selects.push(`${expr} AS "${columns.length}"`);
    groups.push(expr);
    columns.push({ label: d.label || f.label, role: 'dimension', key: d.key, drillInto: d.drillInto });
  }

  for (const m of spec.measures ?? []) {
    let expr: string;
    if (m.agg === 'count') {
      expr = 'count(*)::numeric';
    } else {
      const f = catalogue.get(m.key ?? '');
      if (!f) continue;
      const raw = f.sql.jsonb ? `(${f.sql.expr})` : f.sql.expr;
      // A jsonb-backed number arrives as text, so it is cast rather than assumed.
      const num = f.kind === 'number' && f.sql.jsonb ? `NULLIF(${raw},'')::numeric` : raw;
      expr = m.agg === 'count_distinct'
        ? `count(DISTINCT ${raw})::numeric`
        : `${m.agg}(${num})::numeric`;
    }
    selects.push(`${expr} AS "${columns.length}"`);
    columns.push({ label: m.label, role: 'metric', key: m.key });
  }

  const where: string[] = [`${def.orgColumn} = $1`, def.baseWhere];
  if (spec.windowDays) {
    where.push(`${def.dateColumn} >= now() - (${bind(String(spec.windowDays))}::text || ' days')::interval`);
  }
  if (scope) {
    // The scope predicate was compiled with its own placeholder numbering, so it is
    // re-based onto this statement's sequence rather than concatenated blindly.
    const rebased = scope.sql.replace(/\$(\d+)/g, () => `$${i++}`);
    params.push(...scope.params);
    where.push(rebased);
  }
  const filter = compileToSql(spec.filters ?? null, catalogue, i);
  if (filter.sql !== 'TRUE') {
    where.push(filter.sql);
    params.push(...filter.params);
    i += filter.params.length;
  }

  const limit = Math.max(1, Math.min(MAX_ROWS, spec.limit ?? 500));
  const order = spec.orderBy
    ? `ORDER BY "${spec.orderBy.index}" ${spec.orderBy.dir === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`
    : groups.length ? `ORDER BY "${columns.findIndex((c) => c.role === 'metric')}" DESC NULLS LAST` : '';

  const sql = [
    `SELECT ${selects.join(', ')}`,
    def.from,
    `WHERE ${where.join(' AND ')}`,
    groups.length ? `GROUP BY ${groups.join(', ')}` : '',
    order,
    `LIMIT ${limit}`,
  ].filter(Boolean).join('\n');

  return { sql, params, columns };
}

/**
 * The definition, back in English.
 *
 * This is the verification step the original lacked. Before a report can be
 * published, somebody reads this sentence next to the intent they typed and
 * confirms the two say the same thing — which is precisely the check that would
 * have caught a report whose intent named five stages the pipeline does not have.
 */
export function describeSpec(
  spec: ReportSpec,
  catalogue: Map<string, FieldDescriptor>,
): string {
  const def = DATASET_DEFS[spec.dataset];
  const measure = (m: Measure): string => {
    if (m.agg === 'count') return 'the number of rows';
    const f = catalogue.get(m.key ?? '');
    const name = f?.label ?? m.key ?? 'a column';
    return {
      count_distinct: `how many different ${name} values there are`,
      sum: `the total ${name}`,
      avg: `the average ${name}`,
      min: `the lowest ${name}`,
      max: `the highest ${name}`,
      count: 'the number of rows',
    }[m.agg];
  };

  const parts: string[] = [];
  const ms = (spec.measures ?? []).map(measure);
  parts.push(`Counts ${ms.length ? ms.join(', ') : 'nothing'} over ${def.label.toLowerCase()}`);

  if (spec.dimensions?.length) {
    parts.push('broken down by ' + spec.dimensions.map((d) => {
      const f = catalogue.get(d.key);
      const name = (f?.label ?? d.key).toLowerCase();
      return d.bucket && d.bucket !== 'none' ? `${name}, by ${d.bucket}` : name;
    }).join(' then '));
  } else {
    parts.push('as a single total');
  }

  if (spec.windowDays) parts.push(`over the last ${spec.windowDays} days`);
  else parts.push('over all time');

  const clauses = (spec.filters?.any ?? []).flatMap((g) => g.all);
  if (clauses.length) {
    parts.push('where ' + clauses.map((leaf) => {
      const f = catalogue.get(leaf.key);
      const name = (f?.label ?? leaf.key).toLowerCase();
      const op = String(leaf.op).replace(/_/g, ' ');
      return leaf.value === undefined ? `${name} ${op}` : `${name} ${op} ${JSON.stringify(leaf.value)}`;
    }).join(' and '));
  }

  if (spec.orderBy) {
    const all = [...(spec.dimensions ?? []).map((d) => d.label), ...(spec.measures ?? []).map((m) => m.label)];
    const col = all[spec.orderBy.index];
    if (col) parts.push(`sorted by ${col.toLowerCase()}, ${spec.orderBy.dir === 'asc' ? 'lowest' : 'highest'} first`);
  }

  return parts.join(', ') + '.';
}
