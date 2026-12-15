import Link from 'next/link';
import { pageNum } from '@/lib/paging';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { IconDownload } from '@/components/icons';
import { DataTable, Stats, Note, fmtDateTime, Chip } from '@/components/ui';
import { pool } from '@/db/client';

export const dynamic = 'force-dynamic';

const TYPES = ['call', 'whatsapp', 'email', 'sms'] as const;

export default async function CommunicationsPage({
  searchParams,
}: { searchParams: Promise<{ type?: string; page?: string }> }) {
  const p = await requirePermission('lead.view');
  const sp = await searchParams;
  const type = (TYPES as readonly string[]).includes(sp.type ?? '') ? sp.type! : null;
  const page = pageNum(sp.page);
  const size = 30;

  const params: unknown[] = [p.organizationId];
  const scope = scopeClause(p, 'l', 2);
  if (scope.params.length) params.push(...scope.params);
  let where = `a.organization_id=$1 AND ${scope.sql} AND a.type IN ('call','whatsapp','email','sms')`;
  if (type) { params.push(type); where += ` AND a.type = $${params.length}::activity_type`; }

  const rows = (await pool.query(
    `SELECT a.id, a.type::text AS type, a.occurred_at, a.direction::text AS direction,
            a.call_status::text AS call_status, a.duration_seconds, a.phone_used, a.body,
            a.recording_url, l.id AS lead_id, l.first_name, l.last_name,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
       FROM lead_activities a JOIN leads l ON l.id=a.lead_id
       LEFT JOIN user_org_memberships m ON m.id=a.actor_id
       LEFT JOIN users u ON u.id=m.user_id
      WHERE ${where} ORDER BY a.occurred_at DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, params)).rows;

  const agg = (await pool.query(
    `SELECT count(*) FILTER (WHERE a.type='call' AND a.direction='incoming' AND a.call_status='answered')::int AS in_ans,
            count(*) FILTER (WHERE a.type='call' AND a.direction='incoming' AND a.call_status<>'answered')::int AS in_miss,
            count(*) FILTER (WHERE a.type='call' AND a.direction='outgoing' AND a.call_status='answered')::int AS out_ans,
            count(*) FILTER (WHERE a.type='call' AND a.direction='outgoing' AND a.call_status<>'answered')::int AS out_un,
            count(*) FILTER (WHERE a.recording_url IS NOT NULL)::int AS recorded,
            count(*) FILTER (WHERE a.type='call')::int AS calls
       FROM lead_activities a JOIN leads l ON l.id=a.lead_id
      WHERE a.organization_id=$1 AND ${scope.sql}`, params.slice(0, 1 + scope.params.length))).rows[0];

  return (
    <Shell active="/communications" title="Communications" principal={p}
      subtitle="Every call and message, across all channels"
      actions={<a className="btn" href="/api/export?entity=communications"><IconDownload size={14} /> Export CSV</a>}>
      <Stats items={[
        { label: 'Inbound answered', value: Number(agg.in_ans) },
        { label: 'Inbound missed', value: Number(agg.in_miss), tone: Number(agg.in_miss) ? 'warn' : undefined },
        { label: 'Outbound answered', value: Number(agg.out_ans) },
        { label: 'Outbound unanswered', value: Number(agg.out_un) },
      ]} />
      {Number(agg.calls) > 0 && Number(agg.recorded) === 0 ? (
        <Note>
          No call recordings are stored. Wire a telephony provider to populate them — without
          recordings there is no coaching, no quality assurance and no evidence in a dispute.
        </Note>
      ) : null}
      <div className="views">
        <Link href="/communications" className={!type ? 'on' : ''}>All</Link>
        {TYPES.map((t) => (
          <Link key={t} href={`/communications?type=${t}`} className={type === t ? 'on' : ''}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </Link>
        ))}
      </div>
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="No communications recorded."
        columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.occurred_at) },
          { header: 'Lead', cell: (r) => <Link href={`/leads/${r.lead_id}`}>{[r.first_name, r.last_name].filter(Boolean).join(' ')}</Link> },
          { header: 'Channel', cell: (r) => <Chip>{r.type}</Chip> },
          { header: 'Direction', cell: (r) => r.direction ?? '—' },
          { header: 'Outcome', cell: (r) => r.call_status ?? (r.body ? String(r.body).slice(0, 40) : '—') },
          { header: 'Duration', align: 'right', cell: (r) => (r.duration_seconds ? `${r.duration_seconds}s` : '—') },
          { header: 'Recording', cell: (r) => (r.recording_url ? <a href={r.recording_url}>play</a> : <span className="muted">—</span>) },
          { header: 'By', cell: (r) => r.actor ?? 'system' },
        ]}
      />
    </Shell>
  );
}
