import { requirePermission } from '@/lib/auth/guard';
import { runReport } from '@/lib/insights/reports';
import { csvResponse } from '@/lib/export/csv';
import { pool } from '@/db/client';

export const dynamic = 'force-dynamic';

/** CSV of a built-in report. The first row states the range, so a total can always be read. */
export async function GET(req: Request) {
  const p = await requirePermission('report.view');
  const url = new URL(req.url);
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));
  const rep = await runReport(url.searchParams.get('r') ?? '', p, days);
  if (!rep) return Response.json({ error: 'Unknown report.' }, { status: 404 });
  const to = new Date(); const from = new Date(Date.now() - days * 86_400_000);
  await pool.query(`INSERT INTO export_log (organization_id, membership_id, entity, filter, row_count, includes_pii, ip) VALUES ($1,$2,$3,$4::jsonb,$5,false,$6)`,
    [p.organizationId, p.membershipId, `report:${rep.key}`, JSON.stringify({ days }), rep.rows.length, req.headers.get('x-forwarded-for')?.split(',')[0] ?? null]);
  const range = `${rep.title} — ${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}`;
  return csvResponse(`crm-report-${rep.key}`, [range], [rep.headers, ...rep.rows]);
}
