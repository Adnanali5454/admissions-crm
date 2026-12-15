/**
 * One saved report.
 *
 * Three things here that the product we replaced did not have on its report view.
 *
 * The query is compiled from the stored definition on every open, so this page
 * cannot show a number produced by SQL that no longer matches the schema it was
 * written against.
 *
 * The definition is printed in English at the top, next to the question somebody
 * typed. A reader can see for themselves that the two agree — which is the check
 * that would have caught a report whose intent named five stages the pipeline
 * does not have.
 *
 * And a cell is a link. A dimension that declares what it can be broken down by
 * turns a number into something a reader can open, rather than something they
 * have to take on trust and then ask an analyst about.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Empty, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { loadCatalogue } from '@/lib/conditions';
import { reportCatalogue, datasetLabel } from '@/lib/reports/spec';
import { asSpec, runSpec } from '@/lib/reports/run';
import { ReportChart, type ChartInput } from '@/components/ReportChart';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cell(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (v instanceof Date) return v.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  const n = Number(v);
  if (typeof v !== 'object' && !Number.isNaN(n) && String(v).trim() !== '') {
    return Math.abs(n) >= 1000 ? n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
      : String(Math.round(n * 100) / 100);
  }
  return String(v);
}

export default async function ReportViewPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ by?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();

  const p = await requirePermission('report.view');
  const canManage = p.permissions.has('report.manage');

  const row = (await pool.query(
    `SELECT r.*,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS author,
            NULLIF(trim(concat(vu.first_name,' ',coalesce(vu.last_name,''))),'') AS verifier
       FROM report_definitions r
       LEFT JOIN user_org_memberships m ON m.id = r.created_by_id
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN user_org_memberships vm ON vm.id = r.verified_by_id
       LEFT JOIN users vu ON vu.id = vm.user_id
      WHERE r.id=$1 AND r.organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!row) notFound();

  // Sharing is enforced here, not only in the list. A report URL is a URL and
  // people paste them; a private draft must 404 for anyone it was not shared with.
  const shared = ((row.shared_with_membership_ids ?? []) as string[]).includes(p.membershipId)
    || ((row.shared_with_role_ids ?? []) as string[]).includes(p.roleId);
  const mine = row.created_by_id === p.membershipId;
  if (!canManage && !mine && (row.is_draft || !shared)) notFound();

  let spec = asSpec(row.spec);

  /* A drill-down. The requested breakdown must be one the report's own columns
     declared — otherwise a pasted URL could regroup a report by any column in the
     catalogue, which is a different report wearing this one's name. */
  const offered = new Set(spec.dimensions.flatMap((d) => d.drillInto ?? []));
  const drill = sp.by && offered.has(sp.by) ? sp.by : null;
  if (drill) {
    const lead0 = await loadCatalogue(p.organizationId);
    const cat0 = reportCatalogue(spec.dataset, lead0);
    const f = cat0.get(drill);
    spec = { ...spec, dimensions: [...spec.dimensions, { key: drill, label: f?.label ?? drill }] };
  }

  const started = Date.now();
  const result = await runSpec(p, spec);
  await pool.query(
    `INSERT INTO report_runs (organization_id, report_id, actor_id, row_count, duration_ms, error)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [p.organizationId, id, p.membershipId, result.rows.length, Date.now() - started,
     result.error ?? (result.issues.length ? result.issues.map((i) => i.message).join('; ') : null)]);

  const metricIdx = result.columns.map((c, i) => (c.role === 'metric' ? i : -1)).filter((i) => i >= 0);
  const dimIdx = result.columns.map((c, i) => (c.role === 'dimension' ? i : -1)).filter((i) => i >= 0);
  const chartInput: ChartInput = {
    labels: result.rows.slice(0, 30).map((r) => dimIdx.map((i) => cell(r[i])).join(' · ')),
    series: metricIdx.map((i) => ({
      label: result.columns[i].label,
      values: result.rows.slice(0, 30).map((r) => Number(r[i]) || 0),
    })),
  };

  const totals = metricIdx.map((i) => result.rows.reduce((n, r) => n + (Number(r[i]) || 0), 0));

  return (
    <Shell active="/reports" principal={p} title={row.name as string}
      subtitle={`${datasetLabel(spec.dataset)} · ${result.rows.length} rows · ${result.durationMs}ms`}
      actions={
        <>
          {canManage ? <Link className="btn" href={`/admin/reports?edit=${id}`}>Edit definition</Link> : null}
          {drill ? <Link className="btn" href={`/reports/r/${id}`}>Clear breakdown</Link> : null}
        </>
      }>

      {row.is_draft ? (
        <Note tone="warn">
          <strong>This is a draft.</strong> It has not been verified against the question it was
          written to answer, so nothing here should be quoted yet.
        </Note>
      ) : null}

      {result.issues.length ? (
        <Note tone="danger">
          <strong>This definition no longer resolves.</strong>{' '}
          {result.issues.map((i) => i.message).join(' ')}{' '}
          Nothing is shown rather than a number that would be wrong.
        </Note>
      ) : null}

      {result.error ? (
        <Note tone="danger"><strong>The query failed.</strong> {result.error}</Note>
      ) : null}

      <Card title="What this report says"
        note={row.verified_at
          ? `Verified ${fmtDateTime(row.verified_at)} by ${row.verifier ?? 'someone'} against ${row.verified_row_count} rows.`
          : 'Never verified.'}>
        <div className="kvrow">
          <span>In words</span>
          <span><strong>{result.readback}</strong></span>
        </div>
        {row.intent ? (
          <div className="kvrow"><span>The question asked</span><span>{row.intent}</span></div>
        ) : null}
        {row.verified_readback && row.verified_readback !== result.readback ? (
          <Note tone="warn">
            The definition has changed since it was verified. What was checked read:{' '}
            <em>{row.verified_readback}</em>
          </Note>
        ) : null}
        <div className="kvrow">
          <span>Written by</span>
          <span className="muted">{row.author ?? 'system'} · updated {relative(row.updated_at)}</span>
        </div>
      </Card>

      {result.rows.length === 0 && !result.issues.length && !result.error ? (
        <Empty title="No rows">
          The definition ran and matched nothing. That may be correct — but an empty report and a
          broken one look identical, so check the filters before reading anything into it.
        </Empty>
      ) : (
        <>
          {row.chart_type !== 'table' && chartInput.labels.length ? (
            <Card title={result.columns.filter((c) => c.role === 'metric').map((c) => c.label).join(' and ')}
              note={result.rows.length > 30 ? 'Charting the first 30 rows; the table below has them all.' : undefined}>
              <ReportChart chartType={row.chart_type as string} input={chartInput} />
            </Card>
          ) : null}

          <Card title="Figures"
            note={offered.size
              ? 'A column heading with a link underneath it can be broken down further.'
              : undefined}>
            {offered.size ? (
              <div className="views">
                <Link href={`/reports/r/${id}`} className={!drill ? 'on' : ''}>As written</Link>
                {[...offered].map((k) => (
                  <Link key={k} href={`/reports/r/${id}?by=${encodeURIComponent(k)}`}
                    className={drill === k ? 'on' : ''}>
                    also by {k.replace(/_/g, ' ').replace(/\./g, ' ')}
                  </Link>
                ))}
              </div>
            ) : null}
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    {result.columns.map((c, i) => (
                      <th key={`${c.label}-${i}`} className={c.role === 'metric' ? 'right' : ''}>{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r, ri) => (
                    <tr key={ri}>
                      {r.map((v, ci) => (
                        <td key={ci} className={result.columns[ci].role === 'metric' ? 'right' : ''}>
                          {cell(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {metricIdx.length ? (
                  <tfoot>
                    <tr>
                      {result.columns.map((c, i) => {
                        if (c.role === 'dimension') {
                          return <td key={i} className="muted">{i === 0 ? `${result.rows.length} rows` : ''}</td>;
                        }
                        const t = totals[metricIdx.indexOf(i)];
                        return <td key={i} className="right"><strong>{cell(t)}</strong></td>;
                      })}
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </Card>
        </>
      )}
    </Shell>
  );
}
