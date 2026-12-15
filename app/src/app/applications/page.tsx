import Link from 'next/link';
import { pageNum } from '@/lib/paging';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { IconDownload } from '@/components/icons';
import { DataTable, Stats, Pager, fmtDate, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';

export const dynamic = 'force-dynamic';

export default async function ApplicationsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const p = await requirePermission('application.view');
  const sp = await searchParams;
  const page = pageNum(sp.page);
  const size = 25;

  const params: unknown[] = [p.organizationId];
  const scope = scopeClause(p, 'l', 2);
  if (scope.params.length) params.push(...scope.params);
  const where = `a.organization_id = $1 AND ${scope.sql}`;

  const rows = (await pool.query(
    `SELECT a.id, a.reference, a.status, a.current_step_title,
            a.offer_letter_at, a.offer_accepted_at, a.created_at,
            l.id AS lead_id, l.first_name, l.last_name, tn.name AS course,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS assignee,
            (SELECT string_agg(DISTINCT pm.status::text, ', ') FROM payments pm WHERE pm.application_id = a.id) AS payment_status
       FROM applications a
       JOIN leads l ON l.id = a.lead_id
       LEFT JOIN taxonomy_nodes tn ON tn.id = a.taxonomy_node_id
       LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE ${where}
      ORDER BY a.created_at DESC LIMIT ${size} OFFSET ${(page - 1) * size}`,
    params,
  )).rows;

  const stats = (await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE a.status='submitted')::int AS submitted,
            count(*) FILTER (WHERE a.offer_letter_at IS NOT NULL)::int AS offered,
            count(*) FILTER (WHERE a.offer_accepted_at IS NOT NULL)::int AS accepted
       FROM applications a JOIN leads l ON l.id=a.lead_id WHERE ${where}`, params)).rows[0];

  const total = Number(stats.total);
  const acceptRate = Number(stats.offered)
    ? `${((Number(stats.accepted) / Number(stats.offered)) * 100).toFixed(0)}%` : '—';

  return (
    <Shell active="/applications" title="Applications" principal={p} subtitle={`${total} applications`}
      actions={<a className="btn" href="/api/export?entity=applications"><IconDownload size={14} /> Export CSV</a>}>
      <Stats items={[
        { label: 'Total', value: total },
        { label: 'Submitted, awaiting review', value: Number(stats.submitted) },
        { label: 'Offers issued', value: Number(stats.offered) },
        { label: 'Offer acceptance rate', value: acceptRate },
      ]} />
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="No applications yet."
        columns={[
          { header: 'Reference', cell: (r) => <Link href={`/applications/${r.id}`}>{r.reference ?? '—'}</Link> },
          { header: 'Applicant', cell: (r) => <Link href={`/leads/${r.lead_id}`}>{[r.first_name, r.last_name].filter(Boolean).join(' ')}</Link> },
          { header: 'Course', cell: (r) => r.course ?? '—' },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
          { header: 'Current step', cell: (r) => r.current_step_title ?? '—' },
          { header: 'Offer issued', cell: (r) => fmtDate(r.offer_letter_at) },
          { header: 'Accepted', cell: (r) => fmtDate(r.offer_accepted_at) },
          { header: 'Payments', cell: (r) => r.payment_status ?? '—' },
          { header: 'Owner', cell: (r) => r.assignee ?? '—' },
        ]}
      />
      <Pager page={page} pages={Math.ceil(total / size)} href={(n) => `/applications?page=${n}`} />
    </Shell>
  );
}
