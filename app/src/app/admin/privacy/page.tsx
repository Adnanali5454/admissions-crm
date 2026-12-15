import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, DataTable, Flash, fmtDateTime } from '@/components/ui';
import { pool } from '@/db/client';
import {
  saveSettings, importDnd, addClaim, toggleClaim, addHoliday, removeHoliday, requestErasure, verifyErasure,
  refuseErasure, requestFullExport, approveFullExport,
} from './actions';

export const dynamic = 'force-dynamic';
const BASE = '/admin/privacy';

export default async function PrivacyPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const org = p.organizationId;
  const settings = ((await pool.query(`SELECT settings FROM organizations WHERE id=$1`, [org])).rows[0]?.settings ?? {}) as Record<string, any>;
  const wh = settings.working_hours ?? { start: '09:30', end: '20:00', days: [0, 1, 2, 3, 4, 5, 6] };
  const cover = (await pool.query(
    `SELECT count(*)::int AS leads,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM consent_records c WHERE c.lead_id=l.id AND c.status='given'))::int AS with_consent,
            count(*) FILTER (WHERE l.is_minor)::int AS minors,
            count(*) FILTER (WHERE l.date_of_birth IS NULL)::int AS no_dob
       FROM leads l WHERE l.organization_id=$1 AND l.deleted_at IS NULL`, [org])).rows[0];
  const dnd = Number((await pool.query(`SELECT count(*)::int AS n FROM dnd_numbers WHERE organization_id=$1`, [org])).rows[0].n);
  const claims = (await pool.query(`SELECT id, phrase, reason, active FROM banned_claims WHERE organization_id=$1 ORDER BY phrase`, [org])).rows;
  const holidays = (await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS day, name FROM holidays WHERE organization_id=$1 ORDER BY day DESC LIMIT 30`, [org])).rows;
  const erasures = (await pool.query(
    `SELECT e.id, e.status, e.created_at, e.erase_after, e.reason, l.reference FROM erasure_requests e LEFT JOIN leads l ON l.id=e.lead_id
      WHERE e.organization_id=$1 ORDER BY e.created_at DESC LIMIT 25`, [org])).rows;
  const fulls = (await pool.query(
    `SELECT x.id, x.at, x.reason, x.filter, x.membership_id, x.approved_by_id,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS who
       FROM export_log x LEFT JOIN user_org_memberships m ON m.id=x.membership_id LEFT JOIN users u ON u.id=m.user_id
      WHERE x.organization_id=$1 AND x.entity='FULL EXPORT REQUEST' ORDER BY x.at DESC LIMIT 10`, [org])).rows;
  const recentExports = (await pool.query(
    `SELECT x.at, x.entity, x.row_count, x.includes_pii, x.ip, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS who
       FROM export_log x LEFT JOIN user_org_memberships m ON m.id=x.membership_id LEFT JOIN users u ON u.id=m.user_id
      WHERE x.organization_id=$1 AND x.entity <> 'FULL EXPORT REQUEST' ORDER BY x.at DESC LIMIT 15`, [org])).rows;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  return (
    <Shell active="/admin/privacy" title="Privacy, compliance & controls" principal={p} subtitle="Consent, do-not-disturb, erasure, exports and working hours">
      <Flash ok={sp.ok} error={sp.error} back={BASE} />
      <Stats items={[
        { label: 'Leads', value: cover.leads },
        { label: 'With recorded consent', value: cover.with_consent, tone: cover.with_consent < cover.leads ? 'warn' : 'ok' },
        { label: 'No date of birth', value: cover.no_dob },
        { label: 'Minors', value: cover.minors },
        { label: 'Do-not-disturb numbers', value: dnd },
      ]} />

      <Card title="Controls" note="These settings change how the whole organisation works. Each save is in the audit trail.">
        <form action={saveSettings} className="form">
          <div className="row">
            <label className="inline"><input type="checkbox" name="require_call_outcome" defaultChecked={!!settings.require_call_outcome} /> Require a call outcome before the next call</label>
            <label className="inline"><input type="checkbox" name="capture_unknown_whatsapp" defaultChecked={!!settings.capture_unknown_whatsapp} /> Create a lead from an unknown WhatsApp number</label>
          </div>
          <div className="row">
            <label>Export cap per export (rows)<input type="number" name="export_row_cap" defaultValue={settings.export_row_cap ?? 1000} min={0} /></label>
            <label>Export cap per person per day<input type="number" name="export_row_cap_per_day" defaultValue={settings.export_row_cap_per_day ?? 5000} min={0} /></label>
            <label>First-touch SLA (working minutes, 0 = off)<input type="number" name="first_touch_sla_minutes" defaultValue={settings.first_touch_sla_minutes ?? 60} min={0} /></label>
            <label>Purge unconverted leads after (months, 0 = never)<input type="number" name="retention_months_unconverted" defaultValue={settings.retention_months_unconverted ?? 0} min={0} /></label>
          </div>
          <div className="row">
            <label>Working day starts<input type="time" name="wh_start" defaultValue={wh.start} /></label>
            <label>Working day ends<input type="time" name="wh_end" defaultValue={wh.end} /></label>
            <fieldset style={{ border: 0, padding: 0 }}><legend className="muted">Working days</legend>
              <div className="inline">{days.map((d, i) => <label key={d} className="inline"><input type="checkbox" name="wh_days" value={i} defaultChecked={(wh.days as number[]).includes(i)} /> {d}</label>)}</div></fieldset>
          </div>
          <div><button className="btn p" type="submit">Save controls</button></div>
        </form>
      </Card>

      <Card title="Do-not-disturb register" note="Paste numbers from the national preference register. Matching is on the last ten digits; SMS to a listed number is refused and nobody can override that.">
        <form action={importDnd} className="form">
          <textarea name="numbers" rows={4} placeholder="One per line, or separated by commas" style={{ width: '100%' }} />
          <div><button className="btn p" type="submit">Add to the register</button></div>
        </form>
      </Card>

      <Card title="Claims the library forbids" note="A promotional message containing any active phrase is refused at send time. Guaranteed placement, packages and salaries are the obvious ones.">
        <DataTable rows={claims} getKey={(c) => c.id} empty="None." columns={[
          { header: 'Phrase', cell: (c) => c.phrase }, { header: 'Why', cell: (c) => c.reason ?? '—' },
          { header: '', cell: (c) => <form action={toggleClaim}><input type="hidden" name="id" value={c.id} /><button className="btn sm" type="submit">{c.active ? 'Disable' : 'Enable'}</button></form> },
        ]} />
        <form action={addClaim} className="form inline" style={{ marginTop: 10 }}>
          <input name="phrase" placeholder="e.g. guaranteed 10 LPA" required /><input name="reason" placeholder="Why" />
          <button className="btn p" type="submit">Add</button>
        </form>
      </Card>

      <Card title="Holidays" note="SLA clocks skip these days.">
        <DataTable rows={holidays.map((h) => ({ ...h, id: h.day }))} getKey={(h) => h.id} empty="None." columns={[
          { header: 'Day', cell: (h) => h.day }, { header: 'Name', cell: (h) => h.name },
          { header: '', cell: (h) => <form action={removeHoliday}><input type="hidden" name="day" value={h.day} /><button className="btn sm" type="submit">Remove</button></form> },
        ]} />
        <form action={addHoliday} className="form inline" style={{ marginTop: 10 }}>
          <input type="date" name="day" required /><input name="name" placeholder="Diwali" /><button className="btn p" type="submit">Add</button>
        </form>
      </Card>

      <Card title="Erasure requests" note="Verify who is asking, then the person is warned and the data is erased after 48 hours. The reference, stage history and counts stay so reports do not move.">
        <DataTable rows={erasures} getKey={(e) => e.id} empty="No requests." columns={[
          { header: 'Lead', cell: (e) => e.reference ?? '—' }, { header: 'Status', cell: (e) => e.status },
          { header: 'Asked', cell: (e) => fmtDateTime(e.created_at) }, { header: 'Erases after', cell: (e) => (e.erase_after ? fmtDateTime(e.erase_after) : '—') },
          { header: '', cell: (e) => (
            <span className="inline">
              {e.status === 'requested' ? <form action={verifyErasure}><input type="hidden" name="id" value={e.id} /><button className="btn sm" type="submit">Verify</button></form> : null}
              {['requested', 'verified', 'warned'].includes(e.status) ? <form action={refuseErasure}><input type="hidden" name="id" value={e.id} /><button className="btn sm" type="submit">Close without erasing</button></form> : null}
            </span>) },
        ]} />
        <form action={requestErasure} className="form inline" style={{ marginTop: 10 }}>
          <input name="reference" placeholder="Lead reference (L-…)" required /><input name="requested_by" placeholder="Who asked" /><input name="reason" placeholder="Reason" />
          <button className="btn p" type="submit">Log request</button>
        </form>
      </Card>

      <Card title="Full-database export" note="Two people: one asks (with a reason), a different administrator approves, and the file is available to the requester for 24 hours, once.">
        <DataTable rows={fulls} getKey={(f) => f.id} empty="No requests." columns={[
          { header: 'When', cell: (f) => fmtDateTime(f.at) }, { header: 'Requested by', cell: (f) => f.who ?? '—' }, { header: 'Why', cell: (f) => f.reason },
          { header: 'Status', cell: (f) => String(f.filter?.status ?? '') },
          { header: '', cell: (f) => (
            <span className="inline">
              {f.filter?.status === 'requested' && f.membership_id !== p.membershipId && p.permissions.has('export.approve')
                ? <form action={approveFullExport}><input type="hidden" name="id" value={f.id} /><button className="btn sm" type="submit">Approve</button></form> : null}
              {f.filter?.status === 'approved' && f.membership_id === p.membershipId ? <a className="btn sm" href={`/api/export/full?id=${f.id}`}>Download</a> : null}
            </span>) },
        ]} />
        <form action={requestFullExport} className="form inline" style={{ marginTop: 10 }}>
          <input name="reason" placeholder="Why a full export is needed" style={{ minWidth: 320 }} required /><button className="btn p" type="submit">Request</button>
        </form>
      </Card>

      <Card title="Recent exports" note="Who took what, how many rows, with or without contact details, and from which address.">
        <DataTable rows={recentExports.map((r, i) => ({ ...r, id: String(i) }))} getKey={(r) => r.id} empty="None yet." columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.at) }, { header: 'Who', cell: (r) => r.who ?? '—' }, { header: 'What', cell: (r) => r.entity },
          { header: 'Rows', align: 'right', cell: (r) => r.row_count }, { header: 'Contact details', cell: (r) => (r.includes_pii ? 'yes' : 'masked') }, { header: 'From', cell: (r) => r.ip ?? '—' },
        ]} />
      </Card>
      <Note>Consent is captured on every intake path (forms, manual add, imports, Meta, WhatsApp). Withdrawal is a new row, never an edit, and it blocks that channel for everyone.</Note>
    </Shell>
  );
}
