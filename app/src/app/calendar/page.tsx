import Link from 'next/link';
import { calendarDay } from '@/lib/calendar-day';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Stats, Note, Flash, Empty, fmtMoney } from '@/components/ui';
import { IconChevronLeft, IconChevronRight, IconCheck, IconClock } from '@/components/icons';
import { pool } from '@/db/client';
import { completeFollowUp, snoozeFollowUp } from './actions';

export const dynamic = 'force-dynamic';

/**
 * The calendar.
 *
 * It used to be a table with a Day/Week/Month control that only changed how
 * many rows the query returned — which is the sort of thing nobody notices
 * until they try to answer "what does Thursday look like?" and cannot. This
 * draws the grid the name promises, puts follow-ups, tasks and fee due dates on
 * it together, and lets someone tick a follow-up off or push it without leaving
 * the screen.
 *
 * Everything is server-rendered from a date in the query string, so a
 * particular week has a URL, survives a refresh and can be sent to a colleague.
 */

const VIEWS = ['day', 'week', 'month'] as const;
const KINDS = ['all', 'followups', 'tasks', 'payments'] as const;
type View = (typeof VIEWS)[number];
type Kind = (typeof KINDS)[number];

interface Item {
  id: string; kind: 'followup' | 'task' | 'payment';
  at: Date; status: string; label: string;
  leadId: string | null; leadName: string | null; owner: string | null;
  /** When the miss was escalated to the team leader, if it was. */
  escalatedAt?: Date | null;
}

/** Local midnight, so a day boundary is the one the person is standing in. */
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const sameDay = (a: Date, b: Date) => iso(a) === iso(b);

/** The window a view covers, and the grid it is drawn on. */
function windowFor(view: View, anchor: Date) {
  if (view === 'day') return { from: startOfDay(anchor), to: addDays(anchor, 1), cells: 1, cols: 1 };
  if (view === 'week') {
    // Weeks start on Monday: an admissions week is a working week.
    const dow = (anchor.getDay() + 6) % 7;
    const from = addDays(anchor, -dow);
    return { from, to: addDays(from, 7), cells: 7, cols: 7 };
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const from = addDays(first, -lead);
  return { from, to: addDays(from, 42), cells: 42, cols: 7 };
}

export default async function CalendarPage({ searchParams }: {
  searchParams: Promise<{ view?: string; kind?: string; from?: string; ok?: string; error?: string }>;
}) {
  const p = await requirePermission('lead.view');
  const sp = await searchParams;
  const view: View = (VIEWS as readonly string[]).includes(sp.view ?? '') ? sp.view as View : 'week';
  const kind: Kind = (KINDS as readonly string[]).includes(sp.kind ?? '') ? sp.kind as Kind : 'all';
  const canWork = p.permissions.has('lead.edit');

  const parsed = calendarDay(sp.from) ? new Date(`${sp.from}T00:00:00`) : new Date();
  const anchor = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const { from, to, cells, cols } = windowFor(view, anchor);
  const today = startOfDay(new Date());

  const params: unknown[] = [p.organizationId];
  const scope = scopeClause(p, 'l', 2);
  if (scope.params.length) params.push(...scope.params);
  const range = [from.toISOString(), to.toISOString()];
  const a = params.length + 1, b = params.length + 2;

  const counts = (await pool.query(
    `SELECT count(*) FILTER (WHERE f.status='pending' AND f.due_at < now())::int AS overdue,
            count(*) FILTER (WHERE f.status='pending' AND f.due_at >= now())::int AS upcoming,
            count(*) FILTER (WHERE f.status='missed')::int AS missed,
            count(*) FILTER (WHERE f.status='completed')::int AS completed
       FROM followups f JOIN leads l ON l.id=f.lead_id
      WHERE f.organization_id=$1 AND ${scope.sql}`, params)).rows[0];

  // Three sources, one window, one list. The grid does not care which table a
  // thing came from — the person looking at Thursday does not either.
  const [fu, tk, pay] = await Promise.all([
    kind === 'all' || kind === 'followups'
      ? pool.query(
          `SELECT f.id, f.due_at, f.status, f.message, f.escalated_at, l.id AS lead_id, l.first_name, l.last_name,
                  NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
             FROM followups f JOIN leads l ON l.id=f.lead_id
             LEFT JOIN user_org_memberships m ON m.id=f.assignee_id
             LEFT JOIN users u ON u.id=m.user_id
            WHERE f.organization_id=$1 AND ${scope.sql} AND f.due_at >= $${a} AND f.due_at < $${b}
            ORDER BY f.due_at LIMIT 400`, [...params, ...range])
      : { rows: [] },
    kind === 'all' || kind === 'tasks'
      ? pool.query(
          `SELECT t.id, t.due_at, t.status, t.title AS message, l.id AS lead_id, l.first_name, l.last_name,
                  NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
             FROM tasks t LEFT JOIN leads l ON l.id=t.lead_id
             LEFT JOIN user_org_memberships m ON m.id=t.assignee_id
             LEFT JOIN users u ON u.id=m.user_id
            WHERE t.organization_id=$1 AND (l.id IS NULL OR ${scope.sql})
              AND t.due_at >= $${a} AND t.due_at < $${b}
            ORDER BY t.due_at LIMIT 400`, [...params, ...range])
      : { rows: [] },
    kind === 'all' || kind === 'payments'
      ? pool.query(
          `SELECT pm.id, pm.due_at, pm.status::text AS status, pm.component::text AS component,
                  pm.amount, pm.currency, l.id AS lead_id, l.first_name, l.last_name
             FROM payments pm JOIN leads l ON l.id=pm.lead_id
            WHERE pm.organization_id=$1 AND ${scope.sql}
              AND pm.due_at >= $${a} AND pm.due_at < $${b}
            ORDER BY pm.due_at LIMIT 400`, [...params, ...range])
      : { rows: [] },
  ]);

  const name = (r: Record<string, unknown>) =>
    [r.first_name, r.last_name].filter(Boolean).join(' ') || null;

  const items: Item[] = [
    ...fu.rows.map((r) => ({
      id: r.id as string, kind: 'followup' as const, at: new Date(r.due_at as string),
      status: r.status as string, label: (r.message as string) || 'Follow up',
      leadId: r.lead_id as string | null, leadName: name(r), owner: r.owner as string | null,
      escalatedAt: r.escalated_at ? new Date(r.escalated_at as string) : null,
    })),
    ...tk.rows.map((r) => ({
      id: r.id as string, kind: 'task' as const, at: new Date(r.due_at as string),
      status: r.status as string, label: (r.message as string) || 'Task',
      leadId: r.lead_id as string | null, leadName: name(r), owner: r.owner as string | null,
    })),
    ...pay.rows.map((r) => ({
      id: r.id as string, kind: 'payment' as const, at: new Date(r.due_at as string),
      status: r.status as string,
      label: `${r.component} · ${fmtMoney(r.amount as string, (r.currency as string) ?? 'INR')}`,
      leadId: r.lead_id as string | null, leadName: name(r), owner: null,
    })),
  ].sort((x, y) => x.at.getTime() - y.at.getTime());

  const byDay = new Map<string, Item[]>();
  for (const it of items) {
    const k = iso(it.at);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k)!.push(it);
  }

  const href = (patch: { view?: View; kind?: Kind; from?: string }) => {
    const u = new URLSearchParams();
    const v = patch.view ?? view; const k = patch.kind ?? kind;
    const f = patch.from ?? calendarDay(sp.from);
    if (v !== 'week') u.set('view', v);
    if (k !== 'all') u.set('kind', k);
    if (f) u.set('from', f);
    const s = u.toString();
    return s ? `/calendar?${s}` : '/calendar';
  };
  const shift = (n: number) => {
    const step = view === 'day' ? 1 : view === 'week' ? 7 : 0;
    const next = step
      ? addDays(anchor, n * step)
      : new Date(anchor.getFullYear(), anchor.getMonth() + n, 1);
    return href({ from: iso(next) });
  };

  const title = view === 'month'
    ? anchor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
    : view === 'day'
      ? anchor.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })
      : `${from.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${addDays(from, 6).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;

  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const backTo = href({});

  return (
    <Shell active="/calendar" title="Calendar" principal={p}
      subtitle="Follow-ups, tasks and fee due dates on one grid"
      actions={
        <div className="calnav">
          <Link className="btn sm" href={shift(-1)} aria-label="Previous period"><IconChevronLeft size={14} /></Link>
          <Link className="btn sm" href={href({ from: iso(new Date()) })}>Today</Link>
          <Link className="btn sm" href={shift(1)} aria-label="Next period"><IconChevronRight size={14} /></Link>
          <strong className="caltitle">{title}</strong>
        </div>
      }>

      <Flash ok={sp.ok} error={sp.error} back={backTo} />

      <Stats items={[
        { label: 'Overdue follow-ups', value: Number(counts.overdue), icon: 'calendar',
          tone: Number(counts.overdue) ? 'danger' : undefined },
        { label: 'Upcoming', value: Number(counts.upcoming), icon: 'followups' },
        { label: 'Missed', value: Number(counts.missed), icon: 'alert',
          tone: Number(counts.missed) ? 'warn' : undefined },
        { label: 'Completed', value: Number(counts.completed), icon: 'check' },
      ]} />

      <div className="bar">
        <div className="views" style={{ marginBottom: 0 }}>
          {KINDS.map((k) => (
            <Link key={k} href={href({ kind: k })} className={k === kind ? 'on' : ''}>
              {k === 'all' ? 'Everything' : k.charAt(0).toUpperCase() + k.slice(1)}
            </Link>
          ))}
        </div>
        <div className="views" style={{ marginBottom: 0 }}>
          {VIEWS.map((v) => (
            <Link key={v} href={href({ view: v })} className={v === view ? 'on' : ''}>
              {v.charAt(0).toUpperCase() + v.slice(1)}
            </Link>
          ))}
        </div>
        <span className="spacer" style={{ marginLeft: 'auto' }} />
        <span className="muted">{items.length} in view</span>
      </div>

      {Number(counts.missed) > 0 ? (
        <Note>
          {counts.missed} {Number(counts.missed) === 1 ? 'follow-up was' : 'follow-ups were'} missed. The worker sweeps these hourly and notifies
          the team leader, so a miss escalates rather than sitting on a badge.
        </Note>
      ) : null}

      <div className={`cal cal-${view}`}>
        {cols === 7 ? (
          <div className="calhead">
            {dayNames.map((d) => <div key={d}>{d}</div>)}
          </div>
        ) : null}

        <div className="calgrid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cells }, (_, i) => {
            const d = addDays(from, i);
            const list = byDay.get(iso(d)) ?? [];
            const outside = view === 'month' && d.getMonth() !== anchor.getMonth();
            return (
              <div key={iso(d)} className={`calcell${sameDay(d, today) ? ' today' : ''}${outside ? ' outside' : ''}`}>
                <div className="caldate">
                  <Link href={href({ view: 'day', from: iso(d) })}>
                    {view === 'day'
                      ? d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })
                      : d.getDate()}
                  </Link>
                  {list.length > 3 && view === 'month'
                    ? <span className="calmore">{list.length}</span> : null}
                </div>

                <div className="calitems">
                  {(view === 'month' ? list.slice(0, 3) : list).map((it) => {
                    const late = it.at < new Date() && it.status === 'pending';
                    return (
                      <div key={`${it.kind}-${it.id}`} className={`calitem ${it.kind}${late ? ' late' : ''}${it.status === 'completed' || it.status === 'paid' ? ' done' : ''}`}>
                        <Link href={it.leadId ? `/leads/${it.leadId}` : '/calendar'} className="calitem-main"
                          title={`${it.at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} · ${it.label}${it.owner ? ` · ${it.owner}` : ''}${
                            it.escalatedAt ? ` · escalated ${it.escalatedAt.toLocaleDateString('en-IN')}` : ''}`}>
                          <b>{it.at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</b>
                          <span>{it.leadName ?? it.label}</span>
                          {it.escalatedAt ? <span className="esc" title="Escalated to the team leader">↑</span> : null}
                          {view !== 'month' ? <em>{it.label}</em> : null}
                        </Link>
                        {/* The two things anyone does to a follow-up while reviewing
                            their day; anything else needs the record.

                            A div rather than a span, because a <form> is flow
                            content and the browser silently lifts it out of a
                            phrasing parent — exactly the rearrangement that
                            breaks hydration without ever naming a component. */}
                        {canWork && it.kind === 'followup' && it.status !== 'completed' ? (
                          <div className="calacts">
                            <form action={completeFollowUp}>
                              <input type="hidden" name="id" value={it.id} />
                              <input type="hidden" name="back" value={backTo} />
                              <button className="rowact" type="submit" title="Mark done" aria-label={`Mark the follow-up for ${it.leadName ?? 'this lead'} done`}>
                                <IconCheck size={12} />
                              </button>
                            </form>
                            <form action={snoozeFollowUp}>
                              <input type="hidden" name="id" value={it.id} />
                              <input type="hidden" name="days" value="1" />
                              <input type="hidden" name="back" value={backTo} />
                              <button className="rowact" type="submit" title="Push to tomorrow" aria-label={`Push the follow-up for ${it.leadName ?? 'this lead'} to tomorrow`}>
                                <IconClock size={12} />
                              </button>
                            </form>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                  {view === 'month' && list.length > 3 ? (
                    <Link className="calplus" href={href({ view: 'day', from: iso(d) })}>
                      +{list.length - 3} more
                    </Link>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {items.length === 0 ? (
        <Empty title="Nothing scheduled">
          Nothing falls in this {view}. Use the arrows above to look further out.
        </Empty>
      ) : null}
    </Shell>
  );
}
