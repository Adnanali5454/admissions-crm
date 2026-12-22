'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { loadCatalogue } from '@/lib/conditions';
import type { ConditionSet } from '@/lib/conditions';
import {
  validateSpec, reportCatalogue, describeSpec,
  DATASETS, REPORT_TYPES, CHART_TYPES, AGGREGATIONS, BUCKETS,
  type Dataset, type ReportSpec, type Measure, type Dimension,
} from '@/lib/reports/spec';
import { runSpec } from '@/lib/reports/run';

const BASE = '/admin/reports';
function bad(msg: string): never {
  redirect(`${BASE}?error=${encodeURIComponent(msg)}`);
}

/**
 * Read a report definition out of a form.
 *
 * Everything is checked against the enums here rather than trusted and checked in
 * SQL later. A definition is data that compiles to a query, so the cheapest place
 * to refuse a bad one is before it is ever stored.
 */
function readSpec(formData: FormData): ReportSpec {
  const dataset = String(formData.get('dataset') ?? 'leads') as Dataset;
  if (!DATASETS.includes(dataset)) bad('Unknown dataset.');

  const measures: Measure[] = [];
  for (let n = 0; n < 6; n++) {
    const agg = String(formData.get(`m${n}agg`) ?? '');
    if (!agg) continue;
    if (!(AGGREGATIONS as readonly string[]).includes(agg)) bad(`Unknown aggregation "${agg}".`);
    const key = String(formData.get(`m${n}key`) ?? '').trim() || undefined;
    const label = String(formData.get(`m${n}label`) ?? '').trim();
    measures.push({ agg: agg as Measure['agg'], key, label: label || agg });
  }

  const dimensions: Dimension[] = [];
  for (let n = 0; n < 4; n++) {
    const key = String(formData.get(`d${n}key`) ?? '').trim();
    if (!key) continue;
    const bucket = String(formData.get(`d${n}bucket`) ?? 'none');
    if (!(BUCKETS as readonly string[]).includes(bucket)) bad(`Unknown grouping "${bucket}".`);
    const label = String(formData.get(`d${n}label`) ?? '').trim();
    const drill = String(formData.get(`d${n}drill`) ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    dimensions.push({
      key, label: label || key,
      ...(bucket !== 'none' ? { bucket: bucket as Dimension['bucket'] } : {}),
      ...(drill.length ? { drillInto: drill } : {}),
    });
  }

  let filters: ConditionSet | null = null;
  const rawFilters = String(formData.get('filters') ?? '').trim();
  if (rawFilters) {
    try { filters = JSON.parse(rawFilters) as ConditionSet; }
    catch { bad('The filter is not valid JSON.'); }
  }

  const windowRaw = String(formData.get('windowDays') ?? '').trim();
  const windowDays = windowRaw ? Number(windowRaw) : null;
  if (windowDays != null && (!Number.isFinite(windowDays) || windowDays <= 0)) {
    bad('A rolling window is a positive number of days.');
  }

  const sortIndex = String(formData.get('sortIndex') ?? '').trim();
  const orderBy = sortIndex
    ? { index: Number(sortIndex), dir: String(formData.get('sortDir') ?? 'desc') === 'asc' ? 'asc' as const : 'desc' as const }
    : null;

  return {
    dataset, measures, dimensions, filters, windowDays, orderBy,
    limit: Math.max(1, Math.min(5000, Number(formData.get('limit') ?? 500) || 500)),
  };
}

export async function saveReport(formData: FormData) {
  const p = await requirePermission('report.manage');
  const id = String(formData.get('id') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim() || null;
  const intent = String(formData.get('intent') ?? '').trim() || null;
  const reportType = String(formData.get('reportType') ?? 'table');
  const chartType = String(formData.get('chartType') ?? 'table');
  if (!name) bad('Give the report a name.');
  if (!(REPORT_TYPES as readonly string[]).includes(reportType)) bad('Unknown report type.');
  if (!(CHART_TYPES as readonly string[]).includes(chartType)) bad('Unknown chart type.');

  const spec = readSpec(formData);
  const catalogue = reportCatalogue(spec.dataset, await loadCatalogue(p.organizationId));
  const issues = validateSpec(spec, catalogue);
  if (issues.length) bad(issues.map((i) => i.message).join(' '));

  // The previous CRM had the same report under near-identical names three times over,
  // with no dedupe. Two reports that differ only in capitalisation are two answers
  // to the same question and somebody will quote the wrong one.
  const clash = (await pool.query(
    `SELECT id FROM report_definitions
      WHERE organization_id=$1 AND lower(name)=lower($2) AND id <> $3::uuid`,
    [p.organizationId, name, isUuid(id) ? id : '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) bad(`There is already a report called "${name}".`);

  const shareMembers = formData.getAll('shareMember').map(String).filter(isUuid);
  const shareRoles = formData.getAll('shareRole').map(String).filter(isUuid);

  if (isUuid(id)) {
    const before = (await pool.query(
      `SELECT spec, is_draft FROM report_definitions WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId])).rows[0];
    if (!before) bad('That report is not in this organization.');

    // Changing the definition invalidates the verification. Keeping a green tick
    // against a query somebody has since rewritten is worse than having no tick,
    // because it is a statement that a person checked something they never saw.
    const changed = JSON.stringify(before.spec) !== JSON.stringify(spec);
    await pool.query(
      `UPDATE report_definitions
          SET name=$3, description=$4, intent=$5, spec=$6::jsonb, report_type=$7, chart_type=$8,
              shared_with_membership_ids=$9::jsonb, shared_with_role_ids=$10::jsonb,
              updated_at=now()
              ${changed ? ', verified_at=NULL, verified_by_id=NULL, verified_row_count=NULL, verified_readback=NULL, is_draft=true' : ''}
        WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, name, description, intent, JSON.stringify(spec), reportType, chartType,
       JSON.stringify(shareMembers), JSON.stringify(shareRoles)]);

    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Report','Updated',$2,$3,$4::jsonb,$5)`,
      [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', to: name }]),
       changed ? 'definition changed — verification cleared' : 'metadata changed']);

    revalidatePath(BASE);
    redirect(`${BASE}?edit=${id}&ok=${encodeURIComponent(
      changed ? `"${name}" saved. The definition changed, so it needs verifying again before it can be published.`
              : `"${name}" saved.`)}`);
  }

  const row = (await pool.query(
    `INSERT INTO report_definitions
       (organization_id, name, description, intent, spec, report_type, chart_type,
        shared_with_membership_ids, shared_with_role_ids, created_by_id)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9::jsonb,$10) RETURNING id`,
    [p.organizationId, name, description, intent, JSON.stringify(spec), reportType, chartType,
     JSON.stringify(shareMembers), JSON.stringify(shareRoles), p.membershipId])).rows[0];

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Report','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', to: name }])]);

  revalidatePath(BASE);
  redirect(`${BASE}?edit=${row.id}&ok=${encodeURIComponent(`"${name}" created. Verify it before publishing.`)}`);
}

/**
 * Verify a report, then publish it.
 *
 * This is the step the product we replaced did not have. The compiled query is
 * run against real data, the definition is read back in English, and a person
 * confirms that the readback and the intent they typed say the same thing. It is
 * the only check that would have caught a report whose intent named five stages
 * the pipeline does not have.
 */
export async function verifyReport(formData: FormData) {
  const p = await requirePermission('report.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown report.');

  const row = (await pool.query(
    `SELECT name, spec, intent FROM report_definitions WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!row) bad('That report is not in this organization.');

  const { asSpec } = await import('@/lib/reports/run');
  const spec = asSpec(row.spec);
  const result = await runSpec(p, spec);
  if (result.issues.length) {
    redirect(`${BASE}?edit=${id}&error=${encodeURIComponent(result.issues.map((i) => i.message).join(' '))}`);
  }
  if (result.error) {
    redirect(`${BASE}?edit=${id}&error=${encodeURIComponent(`The query failed: ${result.error}`)}`);
  }
  // A report that returns nothing may be correct, but publishing it unexamined is
  // how an empty table becomes a business number. It is flagged, not blocked.
  const catalogue = reportCatalogue(spec.dataset, await loadCatalogue(p.organizationId));
  const readback = describeSpec(spec, catalogue);

  await pool.query(
    `UPDATE report_definitions
        SET verified_at=now(), verified_by_id=$3, verified_row_count=$4, verified_readback=$5,
            is_draft=false, updated_at=now()
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, p.membershipId, result.rows.length, readback]);

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Report','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId,
     JSON.stringify([{ field: 'is_draft', from: true, to: false }]),
     `verified against ${result.rows.length} rows: ${readback}`]);

  revalidatePath(BASE);
  revalidatePath('/reports');
  redirect(`${BASE}?edit=${id}&ok=${encodeURIComponent(
    result.rows.length === 0
      ? `"${row.name}" is published, but it returned no rows. Check the filters before anyone quotes it.`
      : `"${row.name}" is published — verified against ${result.rows.length} rows.`)}`);
}

/** Back to draft. A published report that turns out to be wrong comes off the shelf. */
export async function unpublishReport(formData: FormData) {
  const p = await requirePermission('report.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown report.');
  const r = (await pool.query(
    `UPDATE report_definitions SET is_draft=true, updated_at=now()
      WHERE id=$1 AND organization_id=$2 RETURNING name`, [id, p.organizationId])).rows[0];
  if (!r) bad('That report is not in this organization.');
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Report','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'is_draft', to: true }])]);
  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(`"${r.name}" is back to draft and is no longer shared.`)}`);
}

export async function deleteReport(formData: FormData) {
  const p = await requirePermission('report.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown report.');
  const runs = Number((await pool.query(
    `SELECT count(*)::int AS n FROM report_runs WHERE report_id=$1`, [id])).rows[0].n);
  // A report somebody has actually run is a number somebody has actually quoted.
  // Retiring it keeps the definition that produced it readable.
  if (runs > 0) {
    bad(`That report has been run ${runs} times. Put it back to draft instead — deleting it would orphan every number it produced.`);
  }
  const r = (await pool.query(
    `DELETE FROM report_definitions WHERE id=$1 AND organization_id=$2 RETURNING name`,
    [id, p.organizationId])).rows[0];
  if (!r) bad('That report is not in this organization.');
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Report','Deleted',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', from: r.name }])]);
  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(`"${r.name}" deleted.`)}`);
}
