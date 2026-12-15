import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Stats, DataTable, Flash, fmtDateTime, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';

export const dynamic = 'force-dynamic';

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; status?: string }> }) {
  const p = await requirePermission('finance.manage');
  const sp = await searchParams;
  const rows = (await pool.query(
    `SELECT f.id, f.status, f.payment_plan, f.registered_at, f.assigned_at, f.drop_reason, f.refund_reason, f.promise_coded, l.id AS lead_id, l.reference, l.first_name, l.last_name,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner,
            jsonb_array_length(f.nbfc_attempts) AS attempts
       FROM finance_cases f JOIN leads l ON l.id=f.lead_id LEFT JOIN user_org_memberships m ON m.id=f.finance_owner_id LEFT JOIN users u ON u.id=m.user_id
      WHERE f.organization_id=$1 ${sp.status ? 'AND f.status=$2' : ''} ORDER BY f.registered_at DESC LIMIT 200`,
    sp.status ? [p.organizationId, sp.status] : [p.organizationId])).rows;
  const by = (await pool.query(`SELECT status, count(*)::int AS n FROM finance_cases WHERE organization_id=$1 GROUP BY status`, [p.organizationId])).rows;
  const n = (s: string) => by.find((b) => b.status === s)?.n ?? 0;
  const unassigned = rows.filter((r) => !r.owner && !['done', 'drop', 'refunded'].includes(r.status)).length;
  return (
    <Shell active="/finance" title="Finance cases" principal={p} subtitle="Registration to completion: lender attempts, drops and refunds, in the CRM and not in a spreadsheet">
      <Flash ok={sp.ok} error={sp.error} back="/finance" />
      <Stats items={[
        { label: 'Pending', value: n('pending') }, { label: 'With a lender', value: n('nbfc_in_progress') + n('approved') + n('rejected_try_next') },
        { label: 'Done', value: n('done'), tone: 'ok' }, { label: 'Dropped', value: n('drop'), tone: n('drop') ? 'warn' : undefined },
        { label: 'Refunded', value: n('refunded') }, { label: 'Unassigned', value: unassigned, tone: unassigned ? 'danger' : undefined },
      ]} />
      <Card title="Cases">
        <DataTable rows={rows} getKey={(r) => r.id} empty="No finance cases yet. One opens when a registration payment settles." columns={[
          { header: 'Lead', cell: (r) => <Link href={`/leads/${r.lead_id}?tab=finance`}>{[r.first_name, r.last_name].filter(Boolean).join(' ') || r.reference}</Link> },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> }, { header: 'Plan', cell: (r) => (r.payment_plan ?? '—').replace(/_/g, ' ') },
          { header: 'Owner', cell: (r) => r.owner ?? <span className="warn">unassigned</span> }, { header: 'Lender tries', align: 'right', cell: (r) => r.attempts },
          { header: 'Registered', cell: (r) => fmtDateTime(r.registered_at) },
          { header: 'Drop / refund', cell: (r) => [r.drop_reason, r.refund_reason && `${r.refund_reason}${r.promise_coded ? ' (promise)' : ''}`].filter(Boolean).join(' · ').replace(/_/g, ' ') || '—' },
        ]} />
      </Card>
    </Shell>
  );
}
