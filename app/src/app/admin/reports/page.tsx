/**
 * Report definitions.
 *
 * The previous CRM had 25 saved reports, a natural-language authoring flow, and three
 * copies of "Call Performance by Counsellor". The good ideas are kept — the
 * English question stored beside the query, column semantics, drill-down,
 * explicit sharing, a draft state — and the two failures are not.
 *
 * The first failure was storing generated SQL. Here `spec` is a structured
 * definition and the query is compiled on every run.
 *
 * The second was that nothing verified the query answered the question. A report
 * cannot be published until somebody has run it and confirmed that the English
 * readback below matches the intent they typed. Changing the definition clears
 * that verification, because a tick against a query nobody has since read is a
 * statement that a person checked something they never saw.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { loadCatalogue } from '@/lib/conditions';
import {
  reportCatalogue, describeSpec, validateSpec,
  DATASETS, REPORT_TYPES, CHART_TYPES, AGGREGATIONS, BUCKETS, datasetLabel,
  type Dataset,
} from '@/lib/reports/spec';
import { asSpec } from '@/lib/reports/run';
import { saveReport, verifyReport, unpublishReport, deleteReport } from './actions';

export const dynamic = 'force-dynamic';

const BASE = '/admin/reports';

export default async function ReportsAdminPage({ searchParams }: {
  searchParams: Promise<{ edit?: string; ok?: string; error?: string; ds?: string }>;
}) {
  const p = await requirePermission('report.manage');
  const sp = await searchParams;

  const rows = (await pool.query(
    `SELECT r.*,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS author,
            NULLIF(trim(concat(vu.first_name,' ',coalesce(vu.last_name,''))),'') AS verifier,
            (SELECT count(*)::int FROM report_runs rr WHERE rr.report_id = r.id) AS runs,
            (SELECT max(created_at) FROM report_runs rr WHERE rr.report_id = r.id) AS last_run_at
       FROM report_definitions r
       LEFT JOIN user_org_memberships m ON m.id = r.created_by_id
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN user_org_memberships vm ON vm.id = r.verified_by_id
       LEFT JOIN users vu ON vu.id = vm.user_id
      WHERE r.organization_id=$1
      ORDER BY r.is_draft, lower(r.name)`, [p.organizationId])).rows;

  const editing = sp.edit === 'new' ? 'new' : rows.find((r) => r.id === sp.edit) ?? null;
  const row = typeof editing === 'object' ? editing : null;

  const spec = asSpec(row?.spec);
  // The dataset picker reloads the field list, so it is a link rather than a
  // client component — the whole screen is one server render and stays that way.
  const dataset = (sp.ds && (DATASETS as readonly string[]).includes(sp.ds)
    ? sp.ds : spec.dataset) as Dataset;

  const lead = await loadCatalogue(p.organizationId);
  const catalogue = reportCatalogue(dataset, lead);
  const fields = [...catalogue.values()].sort((a, b) =>
    (a.group ?? '').localeCompare(b.group ?? '') || a.label.localeCompare(b.label));
  const numeric = fields.filter((f) => f.kind === 'number');

  const readback = row ? describeSpec(asSpec(row.spec), reportCatalogue(asSpec(row.spec).dataset, lead)) : '';
  const issues = row ? validateSpec(asSpec(row.spec), reportCatalogue(asSpec(row.spec).dataset, lead)) : [];

  const members = (await pool.query(
    `SELECT m.id, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`,
    [p.organizationId])).rows;
  const roles = (await pool.query(
    `SELECT id, name FROM roles WHERE organization_id=$1 ORDER BY name`, [p.organizationId])).rows;

  const shareMembers = new Set((row?.shared_with_membership_ids ?? []) as string[]);
  const shareRoles = new Set((row?.shared_with_role_ids ?? []) as string[]);

  const published = rows.filter((r) => !r.is_draft).length;
  const unverified = rows.filter((r) => !r.verified_at).length;
  const stale = rows.filter((r) => r.verified_at
    && Date.now() - new Date(r.verified_at as string).getTime() > 1000 * 60 * 60 * 24 * 180).length;

  const fieldOptions = (
    <>
      <option value="">— none —</option>
      {fields.map((f) => (
        <option key={f.key} value={f.key}>{f.group} · {f.label}</option>
      ))}
    </>
  );

  return (
    <Shell active={BASE} principal={p} title="Reports"
      subtitle={`${published} published · ${rows.length - published} drafts`}
      actions={editing
        ? <Link className="btn" href={BASE}>Cancel</Link>
        : <Link className="btn primary" href={`${BASE}?edit=new`}>New report</Link>}>

      <Flash ok={sp.ok} error={sp.error} back={BASE} />

      <Stats items={[
        { label: 'Published', value: published },
        { label: 'Drafts', value: rows.length - published },
        { label: 'Never verified', value: unverified, tone: unverified ? 'warn' : undefined },
        { label: 'Verified over 6 months ago', value: stale, tone: stale ? 'warn' : undefined },
      ]} />

      <Note>
        A report stores the question you asked and a <strong>structured definition</strong> —
        never generated SQL. The query is compiled fresh on every run, so renaming a field
        updates every report at once instead of silently breaking one. Before a report can be
        published somebody reads the plain-English readback next to the intent and confirms they
        say the same thing; changing the definition clears that and sends it back to draft.
      </Note>

      {editing ? (
        <>
          <Card title={row ? `Edit ${row.name}` : 'New report'}>
            <form action={saveReport} className="form">
              {row ? <input type="hidden" name="id" value={row.id} /> : null}
              <div className="row">
                <label style={{ flex: 2 }}>Name
                  <input type="text" name="name" defaultValue={row?.name ?? ''} required
                    placeholder="Stage funnel and drop-off" />
                </label>
                <label style={{ flex: 1 }}>Shape
                  <select name="reportType" defaultValue={row?.report_type ?? 'table'}>
                    {REPORT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Chart
                  <select name="chartType" defaultValue={row?.chart_type ?? 'table'}>
                    {CHART_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              </div>

              <label>The question, in your own words
                <span>
                  Kept alongside the definition so the report can be explained and audited later.
                  This is what the readback below is checked against.
                </span>
                <textarea name="intent" rows={3} defaultValue={row?.intent ?? ''}
                  placeholder="How many leads are in each stage, and where are we losing the most?" />
              </label>

              <label>Description<span>Internal note — when this is the right report to open.</span>
                <input type="text" name="description" defaultValue={row?.description ?? ''} />
              </label>

              <div className="row">
                <label style={{ flex: 1 }}>What it counts
                  <span>Changing this reloads the field list below.</span>
                  <select name="dataset" defaultValue={dataset}>
                    {DATASETS.map((d) => <option key={d} value={d}>{datasetLabel(d)}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Rolling window<span>Days. Blank means all time.</span>
                  <input type="number" name="windowDays" min={1}
                    defaultValue={spec.windowDays ?? ''} placeholder="30" />
                </label>
                <label style={{ flex: 1 }}>Row limit
                  <input type="number" name="limit" min={1} max={5000} defaultValue={spec.limit ?? 500} />
                </label>
                <span style={{ alignSelf: 'end', paddingBottom: 8 }}>
                  <Link className="btn" href={`${BASE}?edit=${row?.id ?? 'new'}&ds=${dataset}`}>
                    Reload fields
                  </Link>
                </span>
              </div>

              <h3 style={{ fontSize: 14, margin: '14px 0 4px' }}>Measures</h3>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                What the report actually totals. Every report needs at least one.
              </p>
              {[0, 1, 2].map((n) => {
                const m = spec.measures[n];
                return (
                  <div className="row" key={n}>
                    <label style={{ flex: 1 }}>Aggregation
                      <select name={`m${n}agg`} defaultValue={m?.agg ?? (n === 0 ? 'count' : '')}>
                        <option value="">— none —</option>
                        {AGGREGATIONS.map((a) => <option key={a} value={a}>{a.replace('_', ' ')}</option>)}
                      </select>
                    </label>
                    <label style={{ flex: 2 }}>Of<span>Ignored for a plain count.</span>
                      <select name={`m${n}key`} defaultValue={m?.key ?? ''}>
                        <option value="">— rows —</option>
                        {numeric.map((f) => <option key={f.key} value={f.key}>{f.group} · {f.label}</option>)}
                      </select>
                    </label>
                    <label style={{ flex: 2 }}>Column heading
                      <input type="text" name={`m${n}label`} defaultValue={m?.label ?? (n === 0 ? 'Count' : '')} />
                    </label>
                  </div>
                );
              })}

              <h3 style={{ fontSize: 14, margin: '14px 0 4px' }}>Breakdown</h3>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                Leave every row empty for a single total. A drill-down list turns a cell into
                something a reader can open rather than a number they have to take on trust.
              </p>
              {[0, 1, 2].map((n) => {
                const d = spec.dimensions[n];
                return (
                  <div className="row" key={n}>
                    <label style={{ flex: 2 }}>By
                      <select name={`d${n}key`} defaultValue={d?.key ?? ''}>{fieldOptions}</select>
                    </label>
                    <label style={{ flex: 1 }}>Group dates by
                      <select name={`d${n}bucket`} defaultValue={d?.bucket ?? 'none'}>
                        {BUCKETS.map((b) => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </label>
                    <label style={{ flex: 1 }}>Column heading
                      <input type="text" name={`d${n}label`} defaultValue={d?.label ?? ''} />
                    </label>
                    <label style={{ flex: 2 }}>Drill into<span>Comma-separated field keys.</span>
                      <input type="text" name={`d${n}drill`} defaultValue={(d?.drillInto ?? []).join(', ')}
                        placeholder="source_name, assignee_name" />
                    </label>
                  </div>
                );
              })}

              <div className="row">
                <label style={{ flex: 1 }}>Sort by column<span>Zero-based across the columns above.</span>
                  <input type="number" name="sortIndex" min={0}
                    defaultValue={spec.orderBy?.index ?? ''} />
                </label>
                <label style={{ flex: 1 }}>Direction
                  <select name="sortDir" defaultValue={spec.orderBy?.dir ?? 'desc'}>
                    <option value="desc">highest first</option>
                    <option value="asc">lowest first</option>
                  </select>
                </label>
              </div>

              <label>Filter<span>
                A condition set, the same shape a saved view stores — so a filter written on the
                leads list can be pasted straight in here.
              </span>
                <textarea name="filters" rows={3}
                  defaultValue={spec.filters ? JSON.stringify(spec.filters) : ''}
                  placeholder='{"any":[{"all":[{"key":"stage","op":"is","value":"…"}]}]}' />
              </label>

              <h3 style={{ fontSize: 14, margin: '14px 0 4px' }}>Who can open it</h3>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                Private to you unless you name someone. A draft is never shared, whatever is
                ticked here.
              </p>
              <div className="row" style={{ gap: 20, flexWrap: 'wrap' }}>
                <div>
                  <span className="muted" style={{ fontSize: 12 }}>People</span>
                  {members.map((m) => (
                    <label className="inline" key={m.id} style={{ display: 'block' }}>
                      <input type="checkbox" name="shareMember" value={m.id}
                        defaultChecked={shareMembers.has(m.id as string)} /> {m.name ?? 'Unnamed'}
                    </label>
                  ))}
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 12 }}>Roles</span>
                  {roles.map((r) => (
                    <label className="inline" key={r.id} style={{ display: 'block' }}>
                      <input type="checkbox" name="shareRole" value={r.id}
                        defaultChecked={shareRoles.has(r.id as string)} /> {r.name}
                    </label>
                  ))}
                </div>
              </div>

              <div className="formacts">
                <button className="btn primary" type="submit">Save definition</button>
              </div>
            </form>
          </Card>

          {row ? (
            <Card title="Verify before publishing"
              note="Read this back against the question above. If the two do not say the same thing, the report is wrong, however clean the numbers look.">
              {issues.length ? (
                <Note tone="danger">
                  <strong>This definition will not run.</strong> {issues.map((i) => i.message).join(' ')}
                </Note>
              ) : (
                <>
                  <div className="kvrow">
                    <span>In words</span>
                    <span><strong>{readback}</strong></span>
                  </div>
                  {row.intent ? (
                    <div className="kvrow">
                      <span>You asked for</span>
                      <span>{row.intent}</span>
                    </div>
                  ) : (
                    <Note tone="warn">
                      No question was written down, so there is nothing to check the readback
                      against. Add one above — it is the whole point of the verification.
                    </Note>
                  )}
                  <div className="kvrow">
                    <span>Status</span>
                    <span>
                      {row.verified_at
                        ? <>Verified {fmtDateTime(row.verified_at)} by {row.verifier ?? 'someone'} against {row.verified_row_count} rows</>
                        : <span className="warn">Never verified</span>}
                    </span>
                  </div>
                  {row.verified_readback && row.verified_readback !== readback ? (
                    <Note tone="warn">
                      The definition has changed since it was verified. What was checked read:{' '}
                      <em>{row.verified_readback}</em>
                    </Note>
                  ) : null}
                  <div className="bar" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                    <form action={verifyReport}>
                      <input type="hidden" name="id" value={row.id} />
                      <button className="btn primary" type="submit">
                        Run it and publish
                      </button>
                    </form>
                    <Link className="btn" target="_blank" rel="noreferrer" href={`/reports/r/${row.id}`}>
                      Open it
                    </Link>
                    {!row.is_draft ? (
                      <form action={unpublishReport}>
                        <input type="hidden" name="id" value={row.id} />
                        <button className="btn" type="submit">Back to draft</button>
                      </form>
                    ) : null}
                    <form action={deleteReport}>
                      <input type="hidden" name="id" value={row.id} />
                      <button className="btn danger" type="submit">Delete</button>
                    </form>
                  </div>
                </>
              )}
            </Card>
          ) : null}
        </>
      ) : (
        <Card title="Saved reports">
          {rows.length === 0 ? (
            <Empty title="No reports yet"
              action={<Link className="btn primary" href={`${BASE}?edit=new`}>Write the first one</Link>}>
              A report here is a definition, not a query — so it keeps working when the pipeline
              changes underneath it.
            </Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th><th>Counts</th><th>Shape</th><th>Verified</th>
                    <th>Runs</th><th>Last run</th><th>By</th><th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const s = asSpec(r.spec);
                    return (
                      <tr key={r.id} style={{ opacity: r.is_draft ? 0.7 : 1 }}>
                        <td>
                          <strong>{r.name}</strong>
                          {r.is_draft ? <span className="pill warn" style={{ marginLeft: 6 }}>draft</span> : null}
                          {r.description ? <div className="muted" style={{ fontSize: 12 }}>{r.description}</div> : null}
                        </td>
                        <td className="muted">{datasetLabel(s.dataset)}</td>
                        <td className="muted">{r.report_type} · {r.chart_type}</td>
                        <td>
                          {r.verified_at
                            ? <span title={fmtDateTime(r.verified_at)}>{relative(r.verified_at)}</span>
                            : <span className="warn">never</span>}
                        </td>
                        <td className="right">{Number(r.runs ?? 0)}</td>
                        <td className="muted">{r.last_run_at ? relative(r.last_run_at) : '—'}</td>
                        <td className="muted">{r.author ?? 'system'}</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <Link className="btn" href={`${BASE}?edit=${r.id}`}>Edit</Link>{' '}
                          <Link className="btn" href={`/reports/r/${r.id}`}>Open</Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </Shell>
  );
}
