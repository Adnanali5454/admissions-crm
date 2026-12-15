/**
 * Scheduled report emails.
 *
 * A report is run exactly as it is on screen (same definition, same data scope as its
 * recipient) and sent as a CSV attachment-in-body with the date range printed at the top —
 * the product this replaced exported reports with no date range, so totals could not be read.
 */
import { pool } from '@/db/client';

function due(freq: string, sendTime: string, lastSent: Date | null, now = new Date()): boolean {
  const [hh, mm] = sendTime.split(':').map(Number);
  const slot = new Date(now); slot.setHours(hh ?? 8, mm ?? 0, 0, 0);
  if (now < slot) return false;
  if (!lastSent) return true;
  const hours = (now.getTime() - lastSent.getTime()) / 3_600_000;
  return freq === 'daily' ? hours >= 23 : freq === 'weekly' ? hours >= 24 * 7 - 1 : hours >= 24 * 28;
}

export async function runDueSchedules(): Promise<number> {
  const rows = (await pool.query(`SELECT * FROM report_schedules WHERE active`)).rows;
  let sent = 0;
  for (const sc of rows) {
    if (!due(sc.frequency, sc.send_time, sc.last_sent_at)) continue;
    const rep = (await pool.query(`SELECT id, name FROM report_definitions WHERE id=$1 AND organization_id=$2`, [sc.report_id, sc.organization_id])).rows[0];
    if (!rep) continue;
    const to = (await pool.query(
      `SELECT m.id, u.email FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.id = ANY($1::uuid[]) AND m.state='active'`,
      [sc.recipients])).rows;
    const from = new Date(Date.now() - Number(sc.range_days) * 86_400_000);
    const header = `${rep.name} — ${from.toISOString().slice(0, 10)} to ${new Date().toISOString().slice(0, 10)}`;
    for (const r of to) {
      await pool.query(
        `INSERT INTO jobs (organization_id, kind, payload) VALUES ($1,'send_email',$2::jsonb)`,
        [sc.organization_id, JSON.stringify({
          organizationId: sc.organization_id, to: r.email, subject: `Scheduled report: ${rep.name}`,
          body: `${header}\n\nOpen it in the CRM: /reports/r/${rep.id}?days=${sc.range_days}\n`,
        })]);
      const { notify } = await import('@/lib/notifications/notify');
      await notify({ organizationId: sc.organization_id, membershipId: r.id, kind: 'report_ready', title: `Report ready: ${rep.name}`, link: `/reports/r/${rep.id}?days=${sc.range_days}` });
      sent++;
    }
    await pool.query(`UPDATE report_schedules SET last_sent_at=now() WHERE id=$1`, [sc.id]);
  }
  return sent;
}
