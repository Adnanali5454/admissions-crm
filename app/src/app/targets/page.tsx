import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Stats, Flash, Meter } from '@/components/ui';
import { pool } from '@/db/client';
import { teamMembersSql } from '@/lib/auth/team';
import { saveTargets } from './actions';

export const dynamic = 'force-dynamic';
const METRICS = ['calls', 'followups', 'meetings', 'applications', 'enrolled'] as const;

/** Where each counsellor stands today against their daily targets: On Track, Behind Pace, or Over Achieved. */
export default async function TargetsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; status?: string }> }) {
  const p = await requirePermission('report.view');
  const sp = await searchParams;
  const canSet = p.permissions.has('target.manage');
  const people = (await pool.query(
    `SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) AS name, m.manager_membership_id
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
      WHERE m.organization_id=$1 AND m.state='active' AND r.name IN ('Counsellor','Team Leader')
        AND ($2::text = 'org' OR m.id=$3 OR m.id IN ${teamMembersSql('$3')})
      ORDER BY u.first_name`, [p.organizationId, p.scope, p.membershipId])).rows;
  const ids = people.map((x) => x.id);
  const tg = ids.length ? (await pool.query(`SELECT membership_id, metric, per_day FROM counsellor_targets WHERE membership_id = ANY($1::uuid[])`, [ids])).rows : [];
  const act = ids.length ? (await pool.query(
    `SELECT a.actor_id AS id,
            count(*) FILTER (WHERE a.type='call')::int AS calls,
            count(*) FILTER (WHERE a.type='followup_completed')::int AS followups,
            count(*) FILTER (WHERE a.type='meeting')::int AS meetings
       FROM lead_activities a WHERE a.organization_id=$1 AND a.actor_id = ANY($2::uuid[]) AND a.occurred_at >= date_trunc('day', now()) GROUP BY a.actor_id`, [p.organizationId, ids])).rows : [];
  const apps = ids.length ? (await pool.query(
    `SELECT l.assignee_id AS id, count(*)::int AS n FROM applications a JOIN leads l ON l.id=a.lead_id WHERE a.organization_id=$1 AND a.submitted_at >= date_trunc('day', now()) AND l.assignee_id = ANY($2::uuid[]) GROUP BY l.assignee_id`, [p.organizationId, ids])).rows : [];
  const enr = ids.length ? (await pool.query(
    `SELECT l.assignee_id AS id, count(*)::int AS n FROM lead_activities a JOIN leads l ON l.id=a.lead_id JOIN stages st ON st.id=a.to_stage_id AND st.is_enrollment
      WHERE a.organization_id=$1 AND a.type='stage_changed' AND a.occurred_at >= date_trunc('day', now()) AND l.assignee_id = ANY($2::uuid[]) GROUP BY l.assignee_id`, [p.organizationId, ids])).rows : [];

  // The day's pace: the share of working hours that has elapsed, so "behind" means behind where you should be now.
  const { loadCalendar, workingMinutesBetween } = await import('@/lib/governance/business-hours');
  const cal = await loadCalendar(p.organizationId);
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const total = Math.max(1, workingMinutesBetween(startOfDay, new Date(startOfDay.getTime() + 86_400_000), cal));
  const pace = Math.min(1, workingMinutesBetween(startOfDay, new Date(), cal) / total);

  const rows = people.map((x) => {
    const a = act.find((r) => r.id === x.id) ?? { calls: 0, followups: 0, meetings: 0 };
    const done: Record<string, number> = { calls: a.calls, followups: a.followups, meetings: a.meetings,
      applications: apps.find((r) => r.id === x.id)?.n ?? 0, enrolled: enr.find((r) => r.id === x.id)?.n ?? 0 };
    const targets = Object.fromEntries(tg.filter((t) => t.membership_id === x.id).map((t) => [t.metric, Number(t.per_day)]));
    const set = METRICS.filter((m) => targets[m]);
    const ratio = set.length ? set.reduce((s2, m) => s2 + Math.min(2, done[m] / targets[m]), 0) / set.length : null;
    const status = ratio === null ? 'no target' : ratio >= 1 ? 'over achieved' : ratio >= pace * 0.9 ? 'on track' : 'behind pace';
    return { ...x, done, targets, ratio, status };
  });
  const shown = sp.status ? rows.filter((r) => r.status === sp.status) : rows;
  const cnt = (s: string) => rows.filter((r) => r.status === s).length;

  return (
    <Shell active="/targets" title="Daily targets" principal={p} subtitle={`${Math.round(pace * 100)}% of today's working hours have passed`}>
      <Flash ok={sp.ok} error={sp.error} back="/targets" />
      <Stats items={[
        { label: 'On track', value: cnt('on track'), tone: 'ok' }, { label: 'Behind pace', value: cnt('behind pace'), tone: cnt('behind pace') ? 'danger' : undefined },
        { label: 'Over achieved', value: cnt('over achieved'), tone: 'ok' }, { label: 'No target set', value: cnt('no target') },
      ]} />
      <Card title="Today">
        <div className="inline" style={{ marginBottom: 8 }}>
          {['', 'on track', 'behind pace', 'over achieved'].map((s) => <a key={s} className="btn sm" href={s ? `/targets?status=${encodeURIComponent(s)}` : '/targets'}>{s || 'All'}</a>)}
        </div>
        <div className="tablewrap"><table><thead><tr><th>Counsellor</th>{METRICS.map((m) => <th key={m} className="right">{m}</th>)}<th>Status</th></tr></thead>
          <tbody>{shown.map((r) => (
            <tr key={r.id}><td>{r.name}</td>
              {METRICS.map((m) => <td key={m} className="right">{r.targets[m] ? <>{r.done[m]} / {r.targets[m]}<Meter value={r.done[m]} max={r.targets[m]} tone={r.done[m] >= r.targets[m] ? 'ok' : undefined} /></> : <span className="muted">{r.done[m]}</span>}</td>)}
              <td><span className={`pill ${r.status === 'behind pace' ? 'danger' : r.status === 'no target' ? '' : 'ok'}`}>{r.status}</span></td></tr>))}</tbody></table></div>
      </Card>
      {canSet ? (
        <Card title="Assign targets" note="Per working day. Leave a metric at 0 to remove it.">
          <form action={saveTargets} className="form inline" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
            <select name="membership_id" required defaultValue=""><option value="" disabled>Counsellor…</option>{people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            {METRICS.map((m) => <label key={m} className="inline" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>{m}<input name={m} type="number" min={0} defaultValue={0} style={{ width: 70 }} /></label>)}
            <button className="btn p" type="submit">Save</button>
          </form>
        </Card>) : null}
    </Shell>
  );
}
