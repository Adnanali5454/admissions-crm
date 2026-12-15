import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Meter, Empty, fmtMoney, fmtDateTime, relative } from '@/components/ui';
import { IconTrend, IconPhone, IconLeads, IconHelp, IconCheck, NAV_ICONS } from '@/components/icons';
import {
  headline, funnel, unstaged, lossReasons, overdueFollowups, attention,
  sourcePerformance, overContactedList, neverReachedList, counsellorPerformance, callActivity, funnelDropOff, sourceStageMatrix,
  intakeTrend, followupCompliance, queryResponsiveness,
} from '@/lib/reports/queries';

export const dynamic = 'force-dynamic';

const TABS = ['overview', 'pipeline', 'team', 'sources', 'quality', 'saved'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  overview: 'Overview', pipeline: 'Pipeline', team: 'Team',
  sources: 'Sources & spend', quality: 'Data quality', saved: 'Saved reports',
};

const CATEGORY_LABEL: Record<string, string> = {
  contactability: 'Contactability failures',
  qualification: 'Qualification failures',
  genuine_loss: 'Genuine losses',
  competitive: 'Lost to a competitor',
  unclassified: 'Unclassified',
};
const CATEGORY_NOTE: Record<string, string> = {
  contactability: 'A data-quality problem. Fix the capture forms and the number validation.',
  qualification: 'A targeting problem. Fix the campaigns and the audience.',
  genuine_loss: 'A sales and pricing problem. Fix the offer and the finance options.',
  competitive: 'A positioning problem. Fix the differentiation.',
  unclassified: 'Classify these so they can be acted on.',
};

function hhmm(seconds: number) {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
function pct(a: number, b: number) { return b > 0 ? `${Math.round((a / b) * 100)}%` : '—'; }

/** A compact column chart. Inline SVG — no charting library, no external request. */
/**
 * Intake over time.
 *
 * An area for everyone who arrived and a line for the ones who enrolled, on one
 * pair of axes, because the only interesting question about intake volume is
 * what share of it converted. Weekends are banded rather than labelled: the
 * shape of a pipeline is mostly a five-day rhythm, and someone looking at a
 * trough needs to know instantly whether it is a Sunday or a problem.
 *
 * Drawn as SVG with no charting library. It is forty lines, it inherits the
 * theme's colours through currentColor and CSS variables, and it cannot ship a
 * second copy of anything to the browser.
 */
function IntakeChart({ data }: { data: { day: string; leads: number; enrolled: number }[] }) {
  const W = 560, H = 132, PAD_B = 18, PAD_T = 8;
  const max = Math.max(1, ...data.map((d) => d.leads));
  const x = (i: number) => (data.length === 1 ? W / 2 : (i / (data.length - 1)) * W);
  const y = (v: number) => PAD_T + (1 - v / max) * (H - PAD_T - PAD_B);
  const path = (key: 'leads' | 'enrolled') =>
    data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
  const area = `${path('leads')} L${W},${H - PAD_B} L0,${H - PAD_B} Z`;
  const step = W / Math.max(1, data.length);
  const label = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
      aria-label={`Leads per day over the last ${data.length} days, with the enrolled share`}>
      <defs>
        <linearGradient id="intake" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity=".34" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Saturday and Sunday, shaded. A dip you can explain is not a dip. */}
      {data.map((d, i) => {
        const wd = new Date(d.day).getDay();
        return wd === 0 || wd === 6
          ? <rect key={`w${d.day}`} x={x(i) - step / 2} y={PAD_T} width={step} height={H - PAD_T - PAD_B}
              fill="var(--ink-3)" opacity=".07" />
          : null;
      })}

      {[0, 0.5, 1].map((f) => (
        <line key={f} x1="0" x2={W} y1={y(max * f)} y2={y(max * f)}
          stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      ))}

      <path d={area} fill="url(#intake)" />
      <path d={path('leads')} fill="none" stroke="var(--accent)" strokeWidth="1.75"
        strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d={path('enrolled')} fill="none" stroke="var(--ok)" strokeWidth="1.75"
        strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />

      {/* One hit area per day, so the native tooltip names the value under the
          cursor without a client component or a listener. */}
      {data.map((d, i) => (
        <rect key={d.day} x={x(i) - step / 2} y={0} width={step} height={H} fill="transparent">
          <title>{`${label(d.day)} — ${d.leads} lead${d.leads === 1 ? '' : 's'}, ${d.enrolled} enrolled`}</title>
        </rect>
      ))}

      {data.length > 1 ? (
        <>
          <text className="axis" x="2" y={H - 5} textAnchor="start">{label(data[0].day)}</text>
          <text className="axis" x={W - 2} y={H - 5} textAnchor="end">{label(data[data.length - 1].day)}</text>
        </>
      ) : null}
      <text className="axis" x="2" y={y(max) + 9} textAnchor="start">{max}</text>
    </svg>
  );
}

export default async function ReportsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; days?: string }>;
}) {
  const p = await requirePermission('report.view');
  const org = p.organizationId;
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'overview';
  const days = [7, 30, 90].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const href = (t: Tab, d = days) => `/reports?tab=${t}${d !== 30 ? `&days=${d}` : ''}`;

  const [h, f, un, overdue] = await Promise.all([
    headline(org), funnel(org), unstaged(org), overdueFollowups(org),
  ]);
  const staged = f.reduce((n, r) => n + r.leads, 0);
  const max = Math.max(1, ...f.map((r) => r.leads));
  const enrolled = f.filter((s) => s.is_enrollment).reduce((n, s) => n + s.leads, 0);

  return (
    <Shell active="/reports" principal={p} title="Dashboard"
      subtitle="Outcome first, activity second."
      actions={
        <div className="views" style={{ marginBottom: 0 }}>
          {[7, 30, 90].map((d) => (
            <Link key={d} href={href(tab, d)} className={d === days ? 'on' : ''}>{d}d</Link>
          ))}
        </div>
      }
    >
      <div className="tabs">
        {TABS.map((t) => (
          <Link key={t} href={href(t)} className={t === tab ? 'on' : ''}>{TAB_LABEL[t]}</Link>
        ))}
      </div>

      {/* ── OVERVIEW ────────────────────────────────────────────── */}
      {tab === 'overview' ? <OverviewTab org={org} days={days} h={h} un={un} overdue={overdue} staged={staged} enrolled={enrolled} /> : null}

      {/* ── PIPELINE ────────────────────────────────────────────── */}
      {tab === 'pipeline' ? <PipelineTab org={org} f={f} max={max} staged={staged} /> : null}

      {/* ── TEAM ────────────────────────────────────────────────── */}
      {tab === 'team' ? <TeamTab org={org} days={days} /> : null}

      {/* ── SOURCES ─────────────────────────────────────────────── */}
      {tab === 'sources' ? <SourcesTab org={org} /> : null}

      {/* ── DATA QUALITY ────────────────────────────────────────── */}
      {tab === 'quality' ? <QualityTab org={org} h={h} un={un} overdue={overdue} /> : null}

      {/* ── SAVED REPORTS ───────────────────────────────────────── */}
      {tab === 'saved' ? <SavedTab p={p} /> : null}
    </Shell>
  );
}

/**
 * Reports somebody wrote, as opposed to the five above that ship with the product.
 *
 * Private by default and hidden while a draft, so this list is what the person
 * looking at it may actually open — not every report in the organisation with a
 * padlock on most of them.
 */
async function SavedTab({ p }: { p: Awaited<ReturnType<typeof requirePermission>> }) {
  const { visibleReports } = await import('@/lib/reports/run');
  const { datasetLabel } = await import('@/lib/reports/spec');
  const { asSpec } = await import('@/lib/reports/run');
  const rows = await visibleReports(p);
  const canManage = p.permissions.has('report.manage');

  if (!rows.length) {
    return (
      <Card title="Saved reports">
        <Empty title="Nothing saved yet"
          action={canManage
            ? <Link className="btn primary" href="/admin/reports?edit=new">Write one</Link>
            : undefined}>
          A saved report stores the question and a definition rather than a query, so it keeps
          answering the same question when the pipeline changes underneath it.
        </Empty>
      </Card>
    );
  }

  return (
    <Card title={`${rows.length} saved report${rows.length === 1 ? '' : 's'}`}
      note="Compiled fresh each time they are opened."
      actions={canManage ? <Link className="btn" href="/admin/reports">Manage</Link> : undefined}>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Report</th><th>Counts</th><th>Verified</th><th>Last opened</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.id)} style={{ opacity: r.is_draft ? 0.7 : 1 }}>
                <td>
                  <strong>{String(r.name)}</strong>
                  {r.is_draft ? <span className="pill warn" style={{ marginLeft: 6 }}>draft</span> : null}
                  {r.description ? <div className="muted" style={{ fontSize: 12 }}>{String(r.description)}</div> : null}
                </td>
                <td className="muted">{datasetLabel(asSpec(r.spec).dataset)}</td>
                <td>
                  {r.verified_at
                    ? <span title={fmtDateTime(r.verified_at as Date)}>{relative(r.verified_at as Date)}</span>
                    : <span className="warn">never</span>}
                </td>
                <td className="muted">{r.last_run_at ? relative(r.last_run_at as Date) : '—'}</td>
                <td style={{ textAlign: 'right' }}>
                  <Link className="btn" href={`/reports/r/${r.id}`}>Open</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/**
 * What needs doing, in the order a working day is actually organised: people
 * waiting on a human first, money second, machinery last.
 */
function Attention({ h, un, overdue, unanswered, work }: {
  h: Head; un: number; overdue: number; unanswered: number;
  work: { rawLeads: number; overdueFees: number; deadJobs: number; inboundReplies: number };
}) {
  // Each line carries both forms. "1 leads have no owner" reads as a fault in the
  // number rather than in the sentence, and a number people distrust is a number
  // they stop acting on.
  type Job = { n: number; text: string; one?: string; href: string; cta: string; tone?: 'warn' | 'danger'; icon: string };
  const items: Job[] = ([
    { n: unanswered, text: 'applicant queries have never been answered', one: 'applicant query has never been answered', href: '/queries?status=open',
      cta: 'Answer them', tone: 'danger', icon: 'queries' },
    { n: overdue, text: 'follow-ups are past their due time', one: 'follow-up is past its due time', href: '/calendar',
      cta: 'Open the calendar', tone: 'danger', icon: 'calendar' },
    { n: work.inboundReplies, text: 'leads replied on WhatsApp in the last three days', one: 'lead replied on WhatsApp in the last three days', href: '/inbox',
      cta: 'Open the inbox', icon: 'whatsapp' },
    { n: h.unassigned, text: 'leads have no owner', one: 'lead has no owner', href: '/leads?view=unassigned',
      cta: 'Assign them', tone: 'warn', icon: 'users' },
    { n: work.rawLeads, text: 'raw leads are waiting to be triaged', one: 'raw lead is waiting to be triaged', href: '/raw-leads',
      cta: 'Triage', tone: 'warn', icon: 'raw' },
    { n: un, text: 'leads sit in no stage and are missing from every funnel', one: 'lead sits in no stage and is missing from every funnel', href: '/leads',
      cta: 'Work them', tone: 'warn', icon: 'leads' },
    { n: work.overdueFees, text: 'fees are past their due date', one: 'fee is past its due date', href: '/payments',
      cta: 'Chase them', tone: 'warn', icon: 'payments' },
    { n: work.deadJobs, text: 'background jobs failed and are waiting to be replayed', one: 'background job failed and is waiting to be replayed', href: '/admin/jobs',
      cta: 'Inspect', tone: 'danger', icon: 'jobs' },
  ] as Job[]).filter((i) => i.n > 0);

  if (!items.length) {
    return (
      <Card title="Needs attention">
        <div className="allclear">
          <IconCheck size={18} />
          <div>
            <strong>Nothing is waiting.</strong>
            <div className="muted">Every query is answered, every follow-up is on time and every lead has an owner.</div>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card title="Needs attention" note={`${items.length} thing${items.length === 1 ? '' : 's'} to deal with`}>
      <ul className="worklist">
        {items.map((i) => {
          const Icon = NAV_ICONS[i.icon] ?? NAV_ICONS.leads;
          return (
            <li key={i.href + i.text}>
              <Icon size={14} />
              <b className={i.tone ?? ''}>{i.n.toLocaleString()}</b>
              <span>{i.n === 1 && i.one ? i.one : i.text}</span>
              <Link className="btn sm" href={i.href}>{i.cta}</Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** A running total, so a cumulative tile's sparkline climbs rather than jitters. */
function cumulative(xs: number[]): number[] {
  let t = 0;
  return xs.map((x) => (t += x));
}

/**
 * The second half of a window against the first, as a percentage.
 *
 * Crude on purpose: it needs no stored history and no second query, and the
 * question it answers — "is this picking up or falling off?" — does not deserve
 * either. Returned undefined when there is too little data to mean anything.
 */
function half(xs: number[]): { value: number } | undefined {
  if (xs.length < 6) return undefined;
  const mid = Math.floor(xs.length / 2);
  const a = xs.slice(0, mid).reduce((n, x) => n + x, 0);
  const b = xs.slice(mid).reduce((n, x) => n + x, 0);
  if (a === 0) return b === 0 ? { value: 0 } : undefined;
  return { value: Math.round(((b - a) / a) * 100) };
}

/* ── tab bodies ─────────────────────────────────────────────────── */

type Head = Awaited<ReturnType<typeof headline>>;
type Funnel = Awaited<ReturnType<typeof funnel>>[number];

async function OverviewTab({ org, days, h, un, overdue, staged, enrolled }: { org: string; days: number; h: Head; un: number; overdue: number; staged: number; enrolled: number }) {
  const [trend, qr, sources, work] = await Promise.all([
          intakeTrend(org, days), queryResponsiveness(org), sourcePerformance(org), attention(org),
        ]);
        const periodLeads = trend.reduce((n, d) => n + d.leads, 0);
        const periodEnrolled = trend.reduce((n, d) => n + d.enrolled, 0);
        return (
          <>
            {/* Every tile leads to the rows behind it. A number nobody can act on
                is a poster, and the first thing anyone wants after reading
                "19 unassigned" is the list of nineteen. */}
            <Stats items={[
              { label: 'Total leads', value: h.total, icon: 'leads', href: '/leads',
                series: cumulative(trend.map((d) => d.leads)) },
              { label: `Created in ${days}d`, value: periodLeads, icon: 'raw', href: '/leads?sort=created_at&dir=desc',
                series: trend.map((d) => d.leads), delta: half(trend.map((d) => d.leads)) },
              { label: 'Enrolled', value: enrolled, tone: 'ok', hint: `${pct(enrolled, h.total)} of all leads`,
                icon: 'applications', href: '/applications', series: trend.map((d) => d.enrolled) },
              { label: 'Unassigned', value: h.unassigned, tone: h.unassigned ? 'warn' : undefined,
                icon: 'users', href: '/leads?view=unassigned' },
              { label: 'Overdue', value: overdue, tone: overdue ? 'danger' : undefined,
                icon: 'calendar', href: '/calendar' },
              { label: 'Unanswered queries', value: qr.unanswered, tone: qr.unanswered ? 'danger' : undefined,
                icon: 'queries', href: '/queries' },
            ]} />

            {/* Numbers provoke one question — what do I do about it — and until
                this panel existed the answer was to remember which screen held
                the rows. Each line is one thing to do and the control that does
                it. Anything at zero is absent rather than shown as a zero: a
                queue full of noughts is a queue nobody reads. */}
            <Attention h={h} un={un} overdue={overdue} unanswered={qr.unanswered} work={work} />

            <div className="grid2">
              <Card title={`Intake over ${days} days`}
                note={`${periodLeads.toLocaleString()} new · ${periodEnrolled.toLocaleString()} of them enrolled`}>
                {trend.length ? <IntakeChart data={trend} /> : <Empty>No leads in this period.</Empty>}
                <div className="legend">
                  <span><i style={{ background: 'var(--accent)' }} /> Arrived</span>
                  <span><i style={{ background: 'var(--ok)' }} /> Enrolled</span>
                  <span className="muted">Shaded bands are weekends</span>
                </div>
              </Card>

              <Card title="Response time on applicant queries"
                note="First reply and time to close, measured per query.">
                <div className="kvrow"><span>Average first response</span>
                  <strong>{qr.avgFirstHours === null ? '—' : `${qr.avgFirstHours} h`}</strong></div>
                <div className="kvrow"><span>Average time to close</span>
                  <strong>{qr.avgCloseHours === null ? '—' : `${qr.avgCloseHours} h`}</strong></div>
                <div className="kvrow"><span>Never answered</span>
                  <strong className={qr.unanswered ? 'danger' : ''}>{qr.unanswered}</strong></div>
              </Card>
            </div>

            {un > 0 ? (
              <Note tone="warn">
                <strong>{un.toLocaleString()} leads carry no stage.</strong> The funnel below covers{' '}
                {staged.toLocaleString()} of {h.total.toLocaleString()}, so every conversion figure on this
                page understates the truth until these are placed.{' '}
                <Link href="/leads">Open the lead list</Link> to work them.
              </Note>
            ) : null}

            <Card title="Top sources by outcome" note="Measured on enrolment, not on call volume."
              actions={<Link className="btn sm" href="/reports?tab=sources">All sources</Link>}>
              <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                <table>
                  <thead><tr><th>Source</th><th className="right">Leads</th><th className="right">Enrolled</th>
                    <th className="right">Lost</th><th style={{ width: 160 }}>Conversion</th></tr></thead>
                  <tbody>
                    {sources.slice(0, 8).map((r) => (
                      <tr key={r.name}>
                        <td>{r.name}</td>
                        <td className="right">{Number(r.leads).toLocaleString()}</td>
                        <td className="right ok">{Number(r.enrolled).toLocaleString()}</td>
                        <td className="right muted">{Number(r.lost).toLocaleString()}</td>
                        <td>
                          <div className="bararea">
                            <Meter value={Number(r.enrolled)} max={Math.max(1, Number(r.leads))} tone="ok" />
                            <span className="muted" style={{ width: 42, textAlign: 'right' }}>
                              {pct(Number(r.enrolled), Number(r.leads))}
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        );
}

async function PipelineTab({ org, f, max, staged }: { org: string; f: Funnel[]; max: number; staged: number }) {
  const [drop, losses] = await Promise.all([funnelDropOff(org), lossReasons(org)]);
        const lossTotal = [...losses.values()].flat().reduce((n, r) => n + r.leads, 0);
        return (
          <>
            <Card title="Funnel by stage" note={`${staged.toLocaleString()} staged leads`}>
              <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                <table>
                  <thead><tr><th style={{ width: 210 }}>Stage</th><th>Share</th>
                    <th className="right">Leads</th><th className="right">Reached</th><th></th></tr></thead>
                  <tbody>
                    {f.map((r) => {
                      const d = drop.find((x) => x.name === r.name);
                      return (
                        <tr key={r.name}>
                          <td><span className="chip"><span className="dot" style={{ background: r.color }} />{r.name}</span></td>
                          <td>
                            <div style={{
                              background: r.color, height: 12, borderRadius: 4,
                              width: `${Math.max(2, (r.leads / max) * 100)}%`,
                            }} />
                          </td>
                          <td className="right"><strong>{r.leads.toLocaleString()}</strong></td>
                          <td className="right muted">{d ? `${d.dropPct}%` : '—'}</td>
                          <td>{r.is_done ? <span className="pill">terminal</span> : null}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
                &ldquo;Reached&rdquo; is the share of everyone still live at that point who is sitting
                in this stage, so each row shows where the drop-off actually happens.
              </div>
            </Card>

            <Card title={`Why we lose — ${lossTotal.toLocaleString()} closed leads`}
              note="Loss reasons grouped by category, so a wrong phone number is never counted alongside a lost bidding war.">
              {[...losses.entries()].map(([cat, rows]) => {
                const n = rows.reduce((a, r) => a + r.leads, 0);
                return (
                  <div key={cat} style={{ marginBottom: 18 }}>
                    <div className="kvrow" style={{ borderBottom: 0, paddingBottom: 2 }}>
                      <span><strong style={{ color: 'var(--ink)' }}>{CATEGORY_LABEL[cat] ?? cat}</strong></span>
                      <span><strong>{n.toLocaleString()}</strong> <span className="muted">· {pct(n, lossTotal)}</span></span>
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>{CATEGORY_NOTE[cat]}</div>
                    <Meter value={n} max={Math.max(1, lossTotal)}
                      tone={cat === 'contactability' ? 'warn' : cat === 'genuine_loss' ? 'danger' : undefined} />
                    <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {rows.filter((r) => r.leads > 0).map((r) => (
                        <span className="chip" key={r.reason}>{r.reason} <strong>{r.leads}</strong></span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </Card>
          </>
        );
}

async function TeamTab({ org, days }: { org: string; days: number }) {
  const [team, calls, compliance] = await Promise.all([
          counsellorPerformance(org, days), callActivity(org, days), followupCompliance(org, days),
        ]);
        return (
          <>
            <Note>
              Effort and outcome on one row. Counting calls alone rewards dialling; counting
              enrolments alone hides who is doing the work.
            </Note>

            <Card title={`Counsellor performance — last ${days} days`}
              note="Workload, effort and result together.">
              <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                <table>
                  <thead><tr>
                    <th>Counsellor</th><th>Role</th>
                    <th className="right">Open</th><th className="right">New</th>
                    <th className="right">Calls</th><th className="right">Talk time</th>
                    <th className="right">Enrolled</th><th className="right">Lost</th>
                    <th className="right">Overdue</th><th className="right">Never touched</th>
                  </tr></thead>
                  <tbody>
                    {team.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.name ?? '—'}</strong>
                          {r.assignment_state === 'paused'
                            ? <span className="pill warn" style={{ marginLeft: 6 }}>paused</span> : null}
                        </td>
                        <td className="muted">{r.role}</td>
                        <td className="right">{r.open_leads}</td>
                        <td className="right">{r.new_leads}</td>
                        <td className="right">{r.calls}</td>
                        <td className="right muted">{hhmm(r.talk_seconds)}</td>
                        <td className="right ok"><strong>{r.enrolled}</strong></td>
                        <td className="right muted">{r.lost}</td>
                        <td className={`right ${r.overdue ? 'danger' : 'muted'}`}>{r.overdue}</td>
                        <td className={`right ${r.never_touched ? 'warn' : 'muted'}`}>{r.never_touched}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <div className="grid2">
              <Card title={`Call outcomes — last ${days} days`} note="Connect rate, not dial count.">
                {calls.length ? (
                  <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                    <table>
                      <thead><tr><th>Counsellor</th><th className="right">Out</th>
                        <th className="right">Connected</th><th style={{ width: 120 }}>Rate</th>
                        <th className="right">Leads</th></tr></thead>
                      <tbody>
                        {calls.map((r) => (
                          <tr key={r.name ?? 'x'}>
                            <td>{r.name ?? '—'}</td>
                            <td className="right">{r.outgoing}</td>
                            <td className="right">{r.connected}</td>
                            <td>
                              <div className="bararea">
                                <Meter value={r.connected} max={Math.max(1, r.outgoing)}
                                  tone={r.outgoing && r.connected / r.outgoing < 0.2 ? 'danger' : 'ok'} />
                                <span className="muted" style={{ width: 38, textAlign: 'right' }}>
                                  {pct(r.connected, r.outgoing)}
                                </span>
                              </div>
                            </td>
                            <td className="right muted">{r.leads_touched}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <Empty>No calls logged in this period.</Empty>}
              </Card>

              <Card title={`Follow-up discipline — last ${days} days`}
                note="A missed follow-up is the cheapest lost lead there is.">
                {compliance.length ? (
                  <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                    <table>
                      <thead><tr><th>Counsellor</th><th className="right">Completed</th>
                        <th className="right">Missed</th><th className="right">Overdue</th>
                        <th className="right">Upcoming</th></tr></thead>
                      <tbody>
                        {compliance.map((r) => (
                          <tr key={r.name ?? 'x'}>
                            <td>{r.name ?? '—'}</td>
                            <td className="right ok">{r.completed}</td>
                            <td className={`right ${r.missed ? 'danger' : 'muted'}`}>{r.missed}</td>
                            <td className={`right ${r.overdue ? 'warn' : 'muted'}`}>{r.overdue}</td>
                            <td className="right muted">{r.upcoming}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <Empty>No follow-ups scheduled in this period.</Empty>}
              </Card>
            </div>
          </>
        );
}

async function SourcesTab({ org }: { org: string }) {
  const [sources, matrix] = await Promise.all([sourcePerformance(org), sourceStageMatrix(org)]);
        return (
          <>
            <Card title="Source performance" note="Leads, enrolments and losses per source — the outcome view.">
              <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                <table>
                  <thead><tr><th>Source</th><th className="right">Leads</th><th className="right">Enrolled</th>
                    <th className="right">Lost</th><th style={{ width: 180 }}>Conversion</th></tr></thead>
                  <tbody>
                    {sources.map((r) => (
                      <tr key={r.name}>
                        <td>{r.name}</td>
                        <td className="right">{Number(r.leads).toLocaleString()}</td>
                        <td className="right ok">{Number(r.enrolled).toLocaleString()}</td>
                        <td className="right muted">{Number(r.lost).toLocaleString()}</td>
                        <td>
                          <div className="bararea">
                            <Meter value={Number(r.enrolled)} max={Math.max(1, Number(r.leads))} tone="ok" />
                            <span className="muted" style={{ width: 42, textAlign: 'right' }}>
                              {pct(Number(r.enrolled), Number(r.leads))}
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="Source by stage" note="Where each source's leads actually sit. The pivot media spend needs.">
              <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                <table>
                  <thead><tr><th>Source</th>{matrix.stages.map((s) => <th key={s} className="right">{s}</th>)}
                    <th className="right">Total</th></tr></thead>
                  <tbody>
                    {matrix.rows.map((r) => (
                      <tr key={r.source}>
                        <td><strong>{r.source}</strong></td>
                        {matrix.stages.map((s) => (
                          <td key={s} className="right">
                            {r.cells[s] ? r.cells[s].toLocaleString() : <span className="muted">·</span>}
                          </td>
                        ))}
                        <td className="right"><strong>{r.total.toLocaleString()}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        );
}

async function QualityTab({ org, h, un, overdue }: { org: string; h: Head; un: number; overdue: number }) {
  const [over, never] = await Promise.all([overContactedList(org), neverReachedList(org)]);
        return (
          <>
            <Note tone="warn">
              These are exception reports: leads the process is failing rather than leads the market rejected.
              Each one is somebody&rsquo;s morning.
            </Note>
            <Stats items={[
              { label: 'No stage at all', value: un, tone: un ? 'warn' : undefined },
              { label: 'Unassigned', value: h.unassigned, tone: h.unassigned ? 'warn' : undefined },
              { label: 'Over-contacted', value: over.length, tone: over.length ? 'danger' : undefined },
              { label: 'Chased, never reached', value: never.length, tone: never.length ? 'warn' : undefined },
              { label: 'Overdue follow-ups', value: overdue, tone: overdue ? 'danger' : undefined },
            ]} />

            <div className="grid2">
              <Card title="Over-contacted in the last 24 hours"
                note="Anyone contacted more than the policy allows in a day. Each one is a complaint waiting to happen.">
                {over.length ? (
                  <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                    <table>
                      <thead><tr><th>Lead</th><th className="right">Contacts 24h</th><th>Owner</th></tr></thead>
                      <tbody>
                        {over.slice(0, 12).map((r) => (
                          <tr key={r.id}>
                            <td><Link href={`/leads/${r.id}`}>{[r.first_name, r.last_name].filter(Boolean).join(' ') || r.reference}</Link></td>
                            <td className="right danger"><strong>{r.contacts_last_24h}</strong></td>
                            <td className="muted">{r.owner ?? 'Unassigned'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <Empty title="Nobody is being over-contacted">The frequency cap is holding.</Empty>}
              </Card>

              <Card title="Chased repeatedly, never reached"
                note="Usually a bad number, not a cold lead. Worth verifying before dialling again.">
                {never.length ? (
                  <div className="tablewrap" style={{ border: 0, boxShadow: 'none' }}>
                    <table>
                      <thead><tr><th>Lead</th><th className="right">Attempts</th><th>Owner</th></tr></thead>
                      <tbody>
                        {never.slice(0, 12).map((r) => (
                          <tr key={r.id}>
                            <td><Link href={`/leads/${r.id}`}>{[r.first_name, r.last_name].filter(Boolean).join(' ') || r.reference}</Link></td>
                            <td className="right warn"><strong>{r.outgoing_unanswered}</strong></td>
                            <td className="muted">{r.owner ?? 'Unassigned'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <Empty title="Nothing stuck">No lead has been chased past the threshold without an answer.</Empty>}
              </Card>
            </div>
          </>
        );
}
