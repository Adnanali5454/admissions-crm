import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Flash, DataTable, fmtMoney } from '@/components/ui';
import { pool } from '@/db/client';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { parseCsv } from '@/lib/import/csv';

export const dynamic = 'force-dynamic';

async function loadSpend(formData: FormData) {
  'use server';
  const p = await requirePermission('report.manage');
  const platform = String(formData.get('platform') ?? 'meta');
  const parsed = parseCsv(String(formData.get('csv') ?? ''));
  const idx = (names: string[]) => parsed.header.findIndex((h) => names.includes(h.trim().toLowerCase()));
  const d = idx(['day', 'date']), c = idx(['campaign', 'campaign name']), a = idx(['amount', 'spend', 'amount spent']);
  if (d < 0 || c < 0 || a < 0) redirect('/admin/adspend?error=' + encodeURIComponent('The file needs day, campaign and amount (or spend) columns.'));
  let n = 0;
  for (const r of parsed.rows) {
    const amount = Number(String(r[a]).replace(/[^0-9.]/g, ''));
    const day = new Date(r[d]);
    if (!r[c] || !amount || Number.isNaN(day.getTime())) continue;
    await pool.query(
      `INSERT INTO ad_spend (organization_id, day, platform, campaign, amount) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (organization_id, day, platform, campaign) DO UPDATE SET amount=EXCLUDED.amount`,
      [p.organizationId, day.toISOString().slice(0, 10), platform, r[c].trim(), amount.toFixed(2)]);
    n++;
  }
  revalidatePath('/admin/adspend');
  redirect(`/admin/adspend?ok=${encodeURIComponent(`${n} spend rows loaded.`)}`);
}

export default async function AdSpendPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const p = await requirePermission('report.manage');
  const sp = await searchParams;
  const rows = (await pool.query(
    `SELECT platform, campaign, sum(amount)::numeric(12,2) AS spend, min(day) AS from_day, max(day) AS to_day FROM ad_spend WHERE organization_id=$1 GROUP BY 1,2 ORDER BY 3 DESC LIMIT 100`, [p.organizationId])).rows;
  return (
    <Shell active="/admin/adspend" title="Ad spend" principal={p} subtitle="So cost per lead and per enrolment is measured, not estimated">
      <Flash ok={sp.ok} error={sp.error} back="/admin/adspend" />
      <Card title="Load spend" note="Paste a CSV export from Meta or Google with day, campaign and amount columns. Campaign names should match the campaign on your leads.">
        <form action={loadSpend} className="form">
          <select name="platform"><option value="meta">Meta</option><option value="google">Google</option><option value="snapchat">Snapchat</option><option value="other">Other</option></select>
          <textarea name="csv" rows={6} placeholder="day,campaign,amount" style={{ width: '100%' }} required />
          <div><button className="btn p" type="submit">Load</button></div>
        </form>
      </Card>
      <Card title="Loaded">
        <DataTable rows={rows.map((r, i) => ({ ...r, id: String(i) }))} getKey={(r) => r.id} empty="Nothing loaded." columns={[
          { header: 'Platform', cell: (r) => r.platform }, { header: 'Campaign', cell: (r) => r.campaign },
          { header: 'Spend', align: 'right', cell: (r) => fmtMoney(r.spend) }, { header: 'From', cell: (r) => String(r.from_day).slice(0, 10) }, { header: 'To', cell: (r) => String(r.to_day).slice(0, 10) },
        ]} />
      </Card>
    </Shell>
  );
}
