import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, DataTable, Empty, fmtDateTime } from '@/components/ui';
import { REPORT_KEYS, runReport } from '@/lib/insights/reports';
import { pool } from '@/db/client';
import { scheduleReport, unschedule } from './actions';

export const dynamic = 'force-dynamic';

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ r?: string; days?: string; ok?: string }> }) {
  const p = await requirePermission('report.view');
  const sp = await searchParams;
  const key = REPORT_KEYS.some(([k]) => k === sp.r) ? sp.r! : 'speed_to_lead';
  const days = Math.min(365, Math.max(1, Number(sp.days) || 30));
  const rep = await runReport(key, p, days);
  const to = new Date(); const from = new Date(Date.now() - days * 86_400_000);
  const range = `${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}`;
  const people = p.permissions.has('report.schedule')
    ? (await pool.query(`SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) AS name FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`, [p.organizationId])).rows : [];
  const schedules = p.permissions.has('report.schedule')
    ? (await pool.query(`SELECT s.*, d.name FROM report_schedules s JOIN report_definitions d ON d.id=s.report_id WHERE s.organization_id=$1 ORDER BY s.created_at DESC`, [p.organizationId])).rows : [];
  const saved = p.permissions.has('report.schedule')
    ? (await pool.query(`SELECT id, name FROM report_definitions WHERE organization_id=$1 AND NOT is_draft ORDER BY name`, [p.organizationId])).rows : [];

  return (
    <Shell active="/insights" title="Operational reports" principal={p} subtitle={`Range: ${range}`}>
      <Card title="Reports">
        <div className="inline" style={{ flexWrap: 'wrap' }}>
          {REPORT_KEYS.map(([k, label]) => <Link key={k} className={`btn sm${k === key ? ' p' : ''}`} href={`/insights?r=${k}&days=${days}`}>{label}</Link>)}
        </div>
        <div className="inline" style={{ marginTop: 8 }}>
          {[7, 30, 90, 365].map((d) => <Link key={d} className={`btn sm${d === days ? ' p' : ''}`} href={`/insights?r=${key}&days=${d}`}>{d} days</Link>)}
          {rep ? <Link className="btn sm" href={`/insights/download?r=${key}&days=${days}`}>Download CSV</Link> : null}
        </div>
      </Card>
      {rep ? (
        <Card title={rep.title} note={`${rep.blurb} Range: ${range}.`}>
          {rep.note ? <Note>{rep.note}</Note> : null}
          {rep.rows.length === 0 ? <Empty title="Nothing in this range">No rows match.</Empty> : (
            <div className="tablewrap"><table><thead><tr>{rep.headers.map((h) => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>{rep.rows.slice(0, 500).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c instanceof Date ? fmtDateTime(c) : String(c ?? '—')}</td>)}</tr>)}</tbody></table></div>)}
        </Card>) : null}
      {p.permissions.has('report.schedule') ? (
        <Card title="Scheduled report emails" note="A saved report is run as the recipient sees it and sent with its range printed.">
          <DataTable rows={schedules} getKey={(s) => s.id} empty="None scheduled." columns={[
            { header: 'Report', cell: (s) => s.name }, { header: 'When', cell: (s) => `${s.frequency} at ${s.send_time}` }, { header: 'Range', cell: (s) => `${s.range_days} days` },
            { header: 'Recipients', cell: (s) => (s.recipients as string[]).length }, { header: 'Last sent', cell: (s) => (s.last_sent_at ? fmtDateTime(s.last_sent_at) : 'never') },
            { header: '', cell: (s) => <form action={unschedule}><input type="hidden" name="id" value={s.id} /><button className="btn sm" type="submit">Stop</button></form> },
          ]} />
          <form action={scheduleReport} className="form" style={{ marginTop: 10 }}>
            <div className="row">
              <label>Report<select name="report_id" required defaultValue=""><option value="" disabled>Choose…</option>{saved.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
              <label>Every<select name="frequency"><option value="daily">day</option><option value="weekly">week</option><option value="monthly">month</option></select></label>
              <label>At<input type="time" name="send_time" defaultValue="08:00" /></label>
              <label>Range (days)<input type="number" name="range_days" defaultValue={7} min={1} max={365} /></label>
            </div>
            <fieldset style={{ border: 0, padding: 0 }}><legend className="muted">Recipients</legend>
              <div className="inline" style={{ flexWrap: 'wrap' }}>{people.map((x) => <label key={x.id} className="inline"><input type="checkbox" name="recipients" value={x.id} /> {x.name}</label>)}</div></fieldset>
            <div><button className="btn p" type="submit">Schedule</button></div>
          </form>
        </Card>) : null}
    </Shell>
  );
}
