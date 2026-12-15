import Link from 'next/link';
import { pageNum } from '@/lib/paging';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { promoteRawLeads, discardRawLeads } from './actions';
import { Shell } from '@/components/Shell';
import { IconDownload } from '@/components/icons';
import { Flash, DataTable, Note, Pager, fmtDateTime, Chip } from '@/components/ui';
import { pool } from '@/db/client';

import { showPhone, showEmail } from '@/lib/privacy/mask';
export const dynamic = 'force-dynamic';

export default async function RawLeadsPage({ searchParams }: {
  searchParams: Promise<{ page?: string; error?: string }>;
}) {
  const p = await requirePermission('lead.view');
  const sp = await searchParams;
  const page = pageNum(sp.page);
  const size = 25;

  // Raw leads are leads. A user restricted to their own book on /leads must not see
  // the whole org's untriaged pile here.
  const scope = scopeClause(p, 'l', 2);
  const rows = (await pool.query(
    `SELECT l.id, l.reference, l.first_name, l.last_name, l.email, l.phone, l.created_at, src.name AS source
       FROM leads l
       JOIN journeys j ON j.id = l.journey_id AND j.key = 'raw'
       LEFT JOIN sources src ON src.id = l.primary_source_id
      WHERE l.organization_id = $1 AND l.deleted_at IS NULL AND ${scope.sql}
      ORDER BY l.created_at DESC LIMIT $${scope.params.length + 2} OFFSET $${scope.params.length + 3}`,
    [p.organizationId, ...scope.params, size, (page - 1) * size],
  )).rows;

  const total = Number((await pool.query(
    `SELECT count(*)::int AS n FROM leads l JOIN journeys j ON j.id=l.journey_id AND j.key='raw'
      WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND ${scope.sql}`,
    [p.organizationId, ...scope.params])).rows[0].n);

  const canTriage = p.permissions.has('lead.edit');

  return (
    <Shell active="/raw-leads" title="Raw Leads" principal={p} subtitle={`${total} awaiting triage`}
      actions={<a className="btn" href="/api/export?entity=raw-leads"><IconDownload size={14} /> Export CSV</a>}>
      <Flash error={sp.error} back="/raw-leads" />
      <Note>
        The raw journey is for unvalidated inbound: dedupe and verify here, then promote to the
        worked pipeline, so nothing untriaged reaches a counsellor's queue.
        Promoting moves a lead into the worked journey at the default stage and fires the
        routing automation. Discarding is a soft delete and needs a reason, because a
        discarded person who enquires again must still be recognisable as the same person.
      </Note>
      <form action={promoteRawLeads}>
      <DataTable
        rows={rows} getKey={(r) => r.id}
        empty="Nothing waiting. New unvalidated inbound lands here."
        columns={[
          ...(canTriage ? [{
            header: '',
            cell: (r: (typeof rows)[number]) => (
              <input type="checkbox" name="leadIds" value={r.id} aria-label={`Select ${r.reference}`} />
            ),
          }] : []),
          { header: 'Ref', cell: (r) => <Link href={`/leads/${r.id}`}>{r.reference}</Link> },
          { header: 'Name', cell: (r) => [r.first_name, r.last_name].filter(Boolean).join(' ') || '—' },
          { header: 'Email', cell: (r) => showEmail(p.permissions, r.email) },
          { header: 'Phone', cell: (r) => showPhone(p.permissions, r.phone) },
          { header: 'Source', cell: (r) => (r.source ? <Chip>{r.source}</Chip> : '—') },
          { header: 'Arrived', cell: (r) => fmtDateTime(r.created_at) },
        ]}
      />
      {canTriage && rows.length ? (
        <div className="bar" style={{ marginTop: 10, alignItems: 'center' }}>
          <button className="btn p" type="submit" formAction={promoteRawLeads}>Promote selected</button>
          <span className="muted">or</span>
          <input type="text" name="reason" aria-label="Reason for discarding" placeholder="Reason for discarding" />
          <button className="btn" type="submit" formAction={discardRawLeads}>Discard selected</button>
        </div>
      ) : null}
      </form>
      <Pager page={page} pages={Math.ceil(total / size)} href={(n) => `/raw-leads?page=${n}`} />
    </Shell>
  );
}
