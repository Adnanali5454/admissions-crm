/**
 * Running a saved report.
 *
 * Four things happen here that do not happen in a bare query: the caller's data
 * scope is applied, the definition is validated before it compiles, the run is
 * timed and recorded, and a failure is stored rather than thrown into a page.
 *
 * The scope is the important one. A report is not an exemption from record
 * scope — a counsellor running "leads by stage" must see their own rows and
 * nobody else's, and the number at the bottom must agree with what their leads
 * list shows. A reporting layer that quietly reads everything is how a CRM leaks
 * a whole pipeline through a chart.
 */
import { pool } from '@/db/client';
import { loadCatalogue } from '@/lib/conditions';
import { scopeClause } from '@/lib/auth/guard';
import type { Principal } from '@/lib/auth/session';
import {
  compileReport, validateSpec, reportCatalogue, describeSpec,
  type ReportSpec, type Dataset, type SpecIssue,
} from './spec';

export interface ReportResult {
  columns: { label: string; role: 'dimension' | 'metric'; key?: string; drillInto?: string[] }[];
  rows: unknown[][];
  readback: string;
  durationMs: number;
  issues: SpecIssue[];
  error?: string;
}

/** Normalise whatever is in the jsonb column into a spec, defaults and all. */
export function asSpec(raw: unknown): ReportSpec {
  const o = (raw ?? {}) as Partial<ReportSpec>;
  return {
    dataset: (o.dataset ?? 'leads') as Dataset,
    measures: Array.isArray(o.measures) ? o.measures : [],
    dimensions: Array.isArray(o.dimensions) ? o.dimensions : [],
    filters: o.filters ?? null,
    windowDays: o.windowDays ?? null,
    orderBy: o.orderBy ?? null,
    limit: o.limit ?? 500,
  };
}

export async function runSpec(p: Principal, spec: ReportSpec): Promise<ReportResult> {
  const lead = await loadCatalogue(p.organizationId);
  const catalogue = reportCatalogue(spec.dataset, lead);
  const readback = describeSpec(spec, catalogue);

  const issues = validateSpec(spec, catalogue);
  if (issues.length) {
    return { columns: [], rows: [], readback, durationMs: 0, issues };
  }

  // Scope is compiled against the lead alias with its own numbering; the compiler
  // re-bases it onto the report statement.
  const scope = scopeClause(p, 'l', 1);
  const compiled = compileReport(spec, catalogue, p.organizationId, scope);

  const started = Date.now();
  try {
    const res = await pool.query(compiled.sql, compiled.params);
    const rows = res.rows.map((r) =>
      compiled.columns.map((_, idx) => (r as Record<string, unknown>)[String(idx)]));
    return { columns: compiled.columns, rows, readback, durationMs: Date.now() - started, issues: [] };
  } catch (e) {
    // A definition that no longer resolves is reported with the database's own
    // message rather than an empty table. An empty table reads as "no data", which
    // is the single most expensive way for a broken report to fail.
    return {
      columns: compiled.columns, rows: [], readback,
      durationMs: Date.now() - started, issues: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Run a saved definition and record the run. */
export async function runReport(p: Principal, reportId: string): Promise<ReportResult & { name: string }> {
  const row = (await pool.query(
    `SELECT id, name, spec FROM report_definitions WHERE id=$1 AND organization_id=$2`,
    [reportId, p.organizationId])).rows[0];
  if (!row) throw new Error('That report does not exist here.');

  const result = await runSpec(p, asSpec(row.spec));
  await pool.query(
    `INSERT INTO report_runs (organization_id, report_id, actor_id, row_count, duration_ms, error)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [p.organizationId, reportId, p.membershipId, result.rows.length, result.durationMs,
     result.error ?? (result.issues.length ? result.issues.map((i) => i.message).join('; ') : null)]);

  return { ...result, name: row.name as string };
}

/**
 * The reports this principal may open.
 *
 * Private by default. A report is visible to its author, to anyone named on it,
 * to anyone holding a role it was shared with, and to anyone who can manage
 * reports. A draft is visible only to its author — that is what makes drafts
 * useful rather than just a label.
 */
export async function visibleReports(p: Principal): Promise<Record<string, unknown>[]> {
  const canManage = p.permissions.has('report.manage');
  return (await pool.query(
    `SELECT r.*,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS author,
            (SELECT max(created_at) FROM report_runs rr WHERE rr.report_id = r.id) AS last_run_at
       FROM report_definitions r
       LEFT JOIN user_org_memberships m ON m.id = r.created_by_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE r.organization_id = $1
        AND ( $2::boolean
              OR r.created_by_id = $3::uuid
              OR ( r.is_draft = false
                   AND ( r.shared_with_membership_ids @> to_jsonb(ARRAY[$3::text])
                         OR r.shared_with_role_ids @> to_jsonb(ARRAY[$4::text]) ) ) )
      ORDER BY r.is_draft, lower(r.name)`,
    [p.organizationId, canManage, p.membershipId, p.roleId])).rows;
}
