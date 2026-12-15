import Link from 'next/link';
import { calendarDay } from '@/lib/calendar-day';
import { pageNum } from '@/lib/paging';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { IconDownload } from '@/components/icons';
import { DataTable, Note, Pager, fmtDateTime, Chip } from '@/components/ui';
import { pool } from '@/db/client';


export type AuditProps = { searchParams: Promise<{ page?: string; category?: string; action?: string; from?: string; to?: string }> };

export async function AuditView({ searchParams }: AuditProps, base: string) {
  const p = await requirePermission('audit.view');
  const sp = await searchParams;
  const page = pageNum(sp.page);
  const size = 40;

  const params: unknown[] = [p.organizationId];
  let where = 'a.organization_id = $1';
  if (sp.category) { params.push(sp.category); where += ` AND a.category = $${params.length}`; }
  if (sp.action) { params.push(sp.action); where += ` AND a.action = $${params.length}`; }
  // A typed-over address bar is not a date; an unreadable one is ignored rather than sent to Postgres.
  const from = calendarDay(sp.from), to = calendarDay(sp.to);
  if (from) { params.push(from); where += ` AND a.occurred_at >= $${params.length}::date`; }
  // "To" names a day, so the day itself is included.
  if (to) { params.push(to); where += ` AND a.occurred_at < ($${params.length}::date + 1)`; }

  const rows = (await pool.query(
    `SELECT a.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
       FROM audit_log a
       LEFT JOIN user_org_memberships m ON m.id=a.actor_id
       LEFT JOIN users u ON u.id=m.user_id
      WHERE ${where} ORDER BY a.occurred_at DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, params)).rows;

  const total = Number((await pool.query(`SELECT count(*)::int AS n FROM audit_log a WHERE ${where}`, params)).rows[0].n);
  const cats = (await pool.query(
    `SELECT DISTINCT category FROM audit_log WHERE organization_id=$1 ORDER BY 1`, [p.organizationId])).rows;

  const qs = (patch: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...patch })) if (v) u.set(k, v);
    return `${base}?${u.toString()}`;
  };

  return (
    <Shell active={base} title="Audit Log" principal={p} subtitle={`${total} entries`}
      actions={<>
        <form action="/audit" className="inline">
          <input type="date" name="from" aria-label="From date" defaultValue={sp.from ?? ''} />
          <input type="date" name="to" aria-label="To date" defaultValue={sp.to ?? ''} />
          <button className="btn" type="submit">Filter range</button>
        </form>
        <a className="btn" href="/api/export?entity=audit"><IconDownload size={14} /> Export CSV</a>
      </>}>
      <Note tone="ok">
        Field-level before and after on every change, with the actor, their device and their IP.
        Filter by date range, and note that high-impact actions also carry the reason given at
        the time.
      </Note>
      <div className="views">
        <Link href={base} className={!sp.category ? 'on' : ''}>All categories</Link>
        {cats.map((c) => (
          <Link key={c.category} href={qs({ category: c.category, page: undefined })}
            className={sp.category === c.category ? 'on' : ''}>{c.category}</Link>
        ))}
      </div>
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="Nothing recorded in this range."
        columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.occurred_at) },
          { header: 'Actor', cell: (r) => <>{r.actor ?? 'system'} <Chip>{r.actor_kind}</Chip></> },
          { header: 'Category', cell: (r) => r.category },
          { header: 'Action', cell: (r) => r.action },
          { header: 'Changes', cell: (r) => {
            const ch = (r.changes ?? []) as { field: string; from: unknown; to: unknown }[];
            if (!ch.length) return <span className="muted">—</span>;
            return <span style={{ whiteSpace: 'normal' }}>{ch.map((c) =>
              c.from === undefined
                ? `${c.field}: ${JSON.stringify(c.to) ?? '—'}`
                : `${c.field}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to) ?? '—'}`).join('; ')}</span>;
          } },
          { header: 'Reason', cell: (r) => r.reason ?? <span className="muted">—</span> },
          { header: 'From', cell: (r) => <span className="muted">{r.ip ?? '—'} {r.device_class ?? ''}</span> },
        ]}
      />
      <Pager page={page} pages={Math.ceil(total / size)} href={(n) => qs({ page: String(n) })} />
    </Shell>
  );
}
