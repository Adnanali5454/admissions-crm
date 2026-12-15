import Link from 'next/link';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { IconDownload, IconPlus } from '@/components/icons';
import { Flash, Card, DataTable, Stats, Note, fmtDateTime, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';
import { respondToQuery, reopenQuery, assignQuery, createQuery } from './actions';

export const dynamic = 'force-dynamic';

export default async function QueriesPage({ searchParams }: {
  searchParams: Promise<{ status?: string; error?: string; open?: string; raise?: string }>;
}) {
  const p = await requirePermission('lead.view');
  const sp = await searchParams;
  const canAnswer = p.permissions.has('lead.edit');
  const status = ['open', 'ongoing', 'closed'].includes(sp.status ?? '') ? sp.status! : null;

  const params: unknown[] = [p.organizationId];
  const scope = scopeClause(p, 'l', 2);
  if (scope.params.length) params.push(...scope.params);
  let where = `q.organization_id=$1 AND (l.id IS NULL OR ${scope.sql})`;
  if (status) { params.push(status); where += ` AND q.status = $${params.length}`; }

  const rows = (await pool.query(
    `SELECT q.id, q.subject, q.category, q.status, q.created_at, q.first_response_at, q.closed_at,
            l.id AS lead_id, l.first_name, l.last_name,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
       FROM queries q LEFT JOIN leads l ON l.id=q.lead_id
       LEFT JOIN user_org_memberships m ON m.id=q.assignee_id
       LEFT JOIN users u ON u.id=m.user_id
      WHERE ${where} ORDER BY q.created_at DESC LIMIT 100`, params)).rows;

  const counts = (await pool.query(
    `SELECT count(*) FILTER (WHERE q.status='open')::int AS open,
            count(*) FILTER (WHERE q.status='ongoing')::int AS ongoing,
            count(*) FILTER (WHERE q.status='closed')::int AS closed,
            count(*) FILTER (WHERE q.status<>'closed' AND q.first_response_at IS NULL)::int AS unanswered
       FROM queries q LEFT JOIN leads l ON l.id=q.lead_id
      WHERE q.organization_id=$1 AND (l.id IS NULL OR ${scope.sql})`,
    params.slice(0, 1 + scope.params.length))).rows[0];

  const members = canAnswer
    ? (await pool.query(
        `SELECT m.id, u.first_name, u.last_name FROM user_org_memberships m
           JOIN users u ON u.id=m.user_id
          WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`,
        [p.organizationId])).rows
    : [];
  const openRow = canAnswer ? rows.find((r) => r.id === sp.open) : null;

  // Only loaded when the form is open, and only the leads this person may reach:
  // the picker must not become a way to enumerate someone else's book.
  const raiseLeads = sp.raise && canAnswer
    ? (await pool.query(
        `SELECT l.id, l.reference, l.first_name, l.last_name
           FROM leads l
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND ${scope.sql}
          ORDER BY l.updated_at DESC LIMIT 200`,
        params.slice(0, 1 + scope.params.length))).rows
    : [];

  return (
    <Shell active="/queries" title="Queries" principal={p} subtitle="Questions raised by applicants"
      actions={
        <>
          {canAnswer ? (
            <Link className="btn p" href={sp.raise ? '/queries' : '/queries?raise=1'}>
              <IconPlus size={14} /> {sp.raise ? 'Cancel' : 'Raise a query'}
            </Link>
          ) : null}
          <a className="btn" href="/api/export?entity=queries"><IconDownload size={14} /> Export CSV</a>
        </>
      }>
      <Flash error={sp.error} back="/queries" />
      <Stats items={[
        { label: 'Open', value: Number(counts.open), tone: Number(counts.open) ? 'warn' : undefined },
        { label: 'Ongoing', value: Number(counts.ongoing) },
        { label: 'Closed', value: Number(counts.closed) },
        { label: 'Never answered', value: Number(counts.unanswered), tone: Number(counts.unanswered) ? 'danger' : undefined },
      ]} />
      <Note>
        An applicant asking a question is one of the strongest intent signals there is, and it
        scores +8 on engagement. Answer it here: the first reply stamps the response time and
        never moves after, because the metric that matters is time to <em>first</em> response.
      </Note>
      {/* Queries arrive by phone and in person as often as through the portal, and
          until now there was no way to record one that did. Without this the
          response-time figures only ever describe the subset that came in
          electronically, which is the wrong half to measure. */}
      {sp.raise && canAnswer ? (
        <Card title="Raise a query"
          note="For a question asked on a call or at the desk. Attach it to a lead so it lands on their record and scores.">
          <form action={createQuery} className="form" style={{ maxWidth: 620 }}>
            <label>Subject
              <input type="text" name="subject" required maxLength={200}
                placeholder="What did they ask?" autoFocus />
            </label>
            <div className="row">
              <label style={{ flex: 1 }}>Category
                <select name="category" defaultValue="">
                  <option value="">— none —</option>
                  {['admission', 'fees', 'documents', 'schedule', 'technical', 'other']
                    .map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label style={{ flex: 2 }}>Lead <span>Optional — leave blank for a general enquiry</span>
                <select name="leadId" defaultValue="">
                  <option value="">— not linked to a lead —</option>
                  {raiseLeads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {[l.first_name, l.last_name].filter(Boolean).join(' ') || l.reference} · {l.reference}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="bar" style={{ margin: 0 }}>
              <button className="btn p" type="submit">Raise it</button>
              <Link className="btn ghost" href="/queries">Cancel</Link>
            </div>
          </form>
        </Card>
      ) : null}

      <div className="views">
        <Link href="/queries" className={!status ? 'on' : ''}>All</Link>
        {['open', 'ongoing', 'closed'].map((st) => (
          <Link key={st} href={`/queries?status=${st}`} className={status === st ? 'on' : ''}>
            {st.charAt(0).toUpperCase() + st.slice(1)}
          </Link>
        ))}
      </div>
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="No queries."
        columns={[
          { header: 'Subject', cell: (r) => r.subject ?? '—' },
          { header: 'Category', cell: (r) => r.category ?? '—' },
          { header: 'From', cell: (r) => (r.lead_id
            ? <Link href={`/leads/${r.lead_id}`}>{[r.first_name, r.last_name].filter(Boolean).join(' ')}</Link> : '—') },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
          { header: 'Raised', cell: (r) => fmtDateTime(r.created_at) },
          { header: 'First response', cell: (r) => (r.first_response_at ? fmtDateTime(r.first_response_at) : <span className="danger">none</span>) },
          { header: 'Owner', cell: (r) => r.owner ?? '—' },
          ...(canAnswer ? [{
            header: '', cell: (r: { id: string }) => (
              <Link className="btn" href={sp.open === r.id
                ? `/queries${status ? `?status=${status}` : ''}`
                : `/queries?${status ? `status=${status}&` : ''}open=${r.id}`}>
                {sp.open === r.id ? 'Close' : 'Respond'}
              </Link>
            ),
          }] : []),
        ]}
      />

      {openRow ? (
        <div className="card" style={{ marginTop: 14 }}>
          <strong>{openRow.subject ?? 'Query'}</strong>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
            Raised {fmtDateTime(openRow.created_at)}
            {openRow.first_response_at
              ? ` · first answered ${fmtDateTime(openRow.first_response_at)}`
              : ' · never answered'}
          </div>

          {openRow.status === 'closed' ? (
            <form action={reopenQuery} className="bar" style={{ marginBottom: 8 }}>
              <input type="hidden" name="id" value={openRow.id} />
              <span className="muted">This query is closed.</span>
              <button className="btn" type="submit">Reopen</button>
            </form>
          ) : null}

          <form action={respondToQuery} className="form">
            <input type="hidden" name="id" value={openRow.id} />
            <label>Response
              <textarea name="body" rows={4} required
                placeholder="What was said to the applicant" /></label>
            <div className="bar" style={{ marginBottom: 0 }}>
              <label className="inline"><input type="checkbox" name="close" /> Close this query</label>
              <button className="btn p" type="submit">Record response</button>
            </div>
          </form>

          <form action={assignQuery} className="bar" style={{ marginTop: 10, marginBottom: 0 }}>
            <input type="hidden" name="id" value={openRow.id} />
            <span className="muted">Owner</span>
            <select name="assigneeId" aria-label="Assign to" defaultValue="">
              <option value="">— unassigned —</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {[m.first_name, m.last_name].filter(Boolean).join(' ')}
                </option>
              ))}
            </select>
            <button className="btn" type="submit">Assign</button>
          </form>
        </div>
      ) : null}
    </Shell>
  );
}
