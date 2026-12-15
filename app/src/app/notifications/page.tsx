import Link from 'next/link';
import { requirePrincipal } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, fmtDateTime } from '@/components/ui';
import { pool } from '@/db/client';
import { markRead, savePrefs } from './actions';
import { PushToggle } from './PushToggle';

export const dynamic = 'force-dynamic';

const KINDS: [string, string][] = [
  ['followup_missed', 'A follow-up of mine is missed'],
  ['sla_breached', 'A lead of mine breaches its stage SLA'],
  ['lead_assigned', 'A lead is assigned to me'],
  ['approval', 'Something needs my approval'],
  ['consent_withdrawn', 'A lead withdraws consent'],
  ['call_outcome_due', 'A call is waiting for its outcome'],
  ['report_ready', 'A scheduled report is ready'],
];

export default async function NotificationsPage() {
  const p = await requirePrincipal();
  const rows = (await pool.query(
    `SELECT id, kind, title, body, link, read_at, created_at FROM notifications
      WHERE membership_id=$1 ORDER BY created_at DESC LIMIT 100`, [p.membershipId])).rows;
  const prefs = Object.fromEntries((await pool.query(
    `SELECT kind, in_app, push FROM notification_prefs WHERE membership_id=$1`, [p.membershipId])).rows.map((r) => [r.kind, r]));
  const unread = rows.filter((r) => !r.read_at).length;

  return (
    <Shell active="/notifications" title="Notifications" principal={p} subtitle={`${unread} unread`}>
      <Card title="Inbox" note="Newest first. Nothing here contains a phone number or email.">
        {unread ? (
          <form action={markRead}><input type="hidden" name="id" value="all" />
            <button className="btn sm" type="submit">Mark all read</button></form>
        ) : null}
        {rows.length === 0 ? <p className="muted">Nothing yet.</p> : (
          <ul className="notelist">
            {rows.map((n) => (
              <li key={n.id} style={{ opacity: n.read_at ? 0.6 : 1, margin: '8px 0' }}>
                <b>{n.title}</b> <span className="muted">· {fmtDateTime(n.created_at)}</span>
                {n.body ? <div className="muted">{n.body}</div> : null}
                <div className="inline">
                  {n.link ? <Link href={n.link}>Open</Link> : null}
                  {!n.read_at ? (
                    <form action={markRead} className="inline"><input type="hidden" name="id" value={n.id} />
                      <button className="btn sm" type="submit">Mark read</button></form>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="What reaches me" note="In-app is always available. Browser push needs permission from this browser.">
        <PushToggle />
        <form action={savePrefs} className="form">
          <table><thead><tr><th>Event</th><th>In app</th><th>Browser push</th></tr></thead>
            <tbody>
              {KINDS.map(([k, label]) => (
                <tr key={k}><td>{label}</td>
                  <td><input type="checkbox" name={`app_${k}`} defaultChecked={prefs[k]?.in_app ?? true} aria-label={`${label} in app`} /></td>
                  <td><input type="checkbox" name={`push_${k}`} defaultChecked={prefs[k]?.push ?? false} aria-label={`${label} push`} /></td></tr>
              ))}
            </tbody></table>
          <div><button className="btn p" type="submit">Save</button></div>
        </form>
      </Card>
    </Shell>
  );
}
