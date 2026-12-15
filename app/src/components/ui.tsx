import Link from 'next/link';
import type { ReactNode } from 'react';
import { IconAlert, IconCheck, IconInfo, IconChevronLeft, IconChevronRight, IconInbox,
  IconArrowUp, IconArrowDown, IconMinus, IconClose, IconSortUp, IconSortDown, NAV_ICONS } from './icons';

/* ─────────────────────────── primitives ─────────────────────────── */

export function Card({ title, note, children, actions }: {
  title?: string; note?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      {(title || actions) ? (
        <div className="cardhead">
          <div>
            {title ? <h3>{title}</h3> : null}
            {note ? <div className="note-inline">{note}</div> : null}
          </div>
          {actions ? <div className="inline">{actions}</div> : null}
        </div>
      ) : null}
      {!title && note ? <p className="muted" style={{ margin: '0 0 10px' }}>{note}</p> : null}
      {children}
    </div>
  );
}

/** A section heading for a run of cards, so long admin pages have some rhythm. */
export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div style={{ margin: '28px 0 12px' }}>
      <h2 style={{ fontSize: 15, fontWeight: 640 }}>{children}</h2>
      {hint ? <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{hint}</div> : null}
    </div>
  );
}

export function Note({ tone = 'info', children }: {
  tone?: 'info' | 'warn' | 'danger' | 'ok'; children: ReactNode;
}) {
  const Icon = tone === 'danger' || tone === 'warn' ? IconAlert : tone === 'ok' ? IconCheck : IconInfo;
  return (
    <div className={`note${tone === 'info' ? '' : ` ${tone}`}`}>
      <Icon size={15} />
      <div>{children}</div>
    </div>
  );
}

export function Chip({ color, children }: { color?: string; children: ReactNode }) {
  return (
    <span className="chip">
      {color ? <span className="dot" style={{ background: color }} /> : null}
      {children}
    </span>
  );
}

export interface StatItem {
  label: string;
  value: string | number;
  tone?: 'warn' | 'danger' | 'ok';
  hint?: string;
  /** Where pressing the tile goes. A number nobody can act on is a poster. */
  href?: string;
  /** Icon key from NAV_ICONS, for tiles that benefit from one. */
  icon?: string;
  /** Change against the previous comparable window, already computed. */
  delta?: { value: number; suffix?: string; /** true when up is bad */ inverse?: boolean };
  /** Recent history, oldest first. Drawn as a sparkline under the number. */
  series?: number[];
}

/**
 * The tiles across the top of a screen.
 *
 * Three things separate a tile that helps from a tile that decorates: it says
 * what it is without being read twice, it says whether the number is unusual,
 * and pressing it takes you to the rows behind it. A number that supports none
 * of those is a poster, and this component is built so that supplying them is
 * the easy path.
 */
export function Stats({ items }: { items: StatItem[] }) {
  return (
    <div className="stats">
      {items.map((i) => {
        const Icon = i.icon ? NAV_ICONS[i.icon] : undefined;
        const body = (
          <>
            <div className="stathead">
              {Icon ? <Icon size={12} /> : null}
              <div className="statlabel">{i.label}</div>
            </div>
            <div className="statrow">
              <b>{typeof i.value === 'number' ? i.value.toLocaleString() : i.value}</b>
              {i.delta ? <Delta {...i.delta} /> : null}
            </div>
            {i.hint ? <span className="hint">{i.hint}</span> : null}
            {i.series && i.series.length > 1 ? <Sparkline points={i.series} /> : null}
          </>
        );
        const cls = `stat${i.tone ? ` ${i.tone}` : ''}`;
        return i.href
          ? <Link className={cls} href={i.href} key={i.label}>{body}</Link>
          : <div className={cls} key={i.label}>{body}</div>;
      })}
    </div>
  );
}

/**
 * A change, with its direction and whether that direction is good news.
 *
 * Up is not universally good: more overdue follow-ups is worse, not better, so
 * the caller says which way is which and the arrow only reports the direction.
 */
export function Delta({ value, suffix = '%', inverse }: { value: number; suffix?: string; inverse?: boolean }) {
  const dir = value > 0 ? 'up' : value < 0 ? 'down' : 'flat';
  const Icon = dir === 'up' ? IconArrowUp : dir === 'down' ? IconArrowDown : IconMinus;
  return (
    <span className={`delta ${dir}${inverse ? ' inverse' : ''}`}
      title={`${value > 0 ? '+' : ''}${value}${suffix} against the previous period`}>
      <Icon size={11} />{Math.abs(value)}{suffix}
    </span>
  );
}

/**
 * A sparkline: no axes, no labels, no tooltip.
 *
 * It answers one question — is this number normal for us — and anything it
 * cannot answer belongs on a real chart with an axis. Flat series are drawn on
 * the centre line rather than at the bottom, so "unchanged" does not read as
 * "zero".
 */
export function Sparkline({ points, height = 22 }: { points: number[]; height?: number }) {
  if (points.length < 2) return null;
  // A series that never moves draws a rule across the tile, which reads as a
  // divider rather than as data. Nothing to show is better than noise.
  if (points.every((v) => v === points[0])) return null;
  const w = 100;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min;
  const y = (v: number) => (span === 0 ? height / 2 : height - 2 - ((v - min) / span) * (height - 4));
  const x = (i: number) => (i / (points.length - 1)) * w;
  const line = points.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  const area = `${line} L${w},${height} L0,${height} Z`;
  const last = points[points.length - 1];
  // A stable id per instance so two sparklines on one page do not share a fill.
  const gid = `sf${points.length}-${Math.round(min)}-${Math.round(max)}-${Math.round(last)}`;
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity=".28" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="area" d={area} fill={`url(#${gid})`} />
      <path className="line" d={line} />
      <circle cx={w} cy={y(last)} r="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * Initials on a colour derived from the name.
 *
 * Deterministic, so the same colleague is the same colour on every screen
 * without anyone storing a preference, and the hue ramp avoids the reds and
 * greens the product uses to mean something.
 */
export function Avatar({ name, large }: { name: string; large?: boolean }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const hue = 185 + (h % 130);          // teal through violet; never red or green
  return (
    <span className={`av${large ? ' lg' : ''}`} aria-hidden="true"
      style={{ background: `hsl(${hue} 42% 42%)`, color: '#fff' }}>{initials}</span>
  );
}

/**
 * The result of the last action, shown under the page title.
 *
 * Server actions redirect with ?ok= or ?error=, so this is the one place that
 * result can be read. It goes where the eye already is rather than into a
 * corner, and it carries a dismiss link that simply drops the parameter.
 */
export function Flash({ ok, error, back }: { ok?: string; error?: string; back: string }) {
  const msg = error ?? ok;
  if (!msg) return null;
  return (
    <div className={`flash${error ? ' bad' : ''}`} role="status">
      {error ? <IconAlert size={14} /> : <IconCheck size={14} />}
      <div>{msg}</div>
      <Link href={back} aria-label="Dismiss this message"><IconClose size={13} /></Link>
    </div>
  );
}

/** A horizontal proportion bar — used for funnels, quotas and share-of-total. */
export function Meter({ value, max, tone }: { value: number; max: number; tone?: 'ok' | 'warn' | 'danger' }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const colour = tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)'
    : tone === 'ok' ? 'var(--ok)' : 'var(--navy)';
  return <span className="meter"><i style={{ width: `${pct}%`, background: colour }} /></span>;
}

export function Empty({ children, title, action }: {
  children?: ReactNode; title?: string; action?: ReactNode;
}) {
  return (
    <div className="empty">
      <IconInbox size={26} />
      {title ? <div className="t">{title}</div> : null}
      {children ? <div>{children}</div> : null}
      {action}
    </div>
  );
}

/**
 * A column heading that sorts.
 *
 * Pressing it sorts descending first, because the question behind almost every
 * sort in a CRM is "who is at the top" rather than "who is at the bottom".
 * Pressing the column that is already sorted reverses it. The arrow is drawn
 * only on the active column; a row of arrows teaches nothing.
 */
export function SortHead({ label, column, current, dir, href, align }: {
  label: string; column: string;
  current?: string; dir?: 'asc' | 'desc';
  href: (sort: string, dir: 'asc' | 'desc') => string;
  align?: 'left' | 'right';
}) {
  const on = current === column;
  const next: 'asc' | 'desc' = on && dir === 'desc' ? 'asc' : 'desc';
  const Icon = !on ? null : dir === 'asc' ? IconSortUp : IconSortDown;
  return (
    <Link className={`sortable${on ? ' on' : ''}`} href={href(column, next)}
      style={align === 'right' ? { justifyContent: 'flex-end' } : undefined}
      aria-label={`Sort by ${label}, ${next === 'asc' ? 'ascending' : 'descending'}`}>
      {label}{Icon ? <Icon size={11} /> : null}
    </Link>
  );
}

/* ─────────────────────────── data table ─────────────────────────── */

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  width?: number;
}

export function DataTable<T>({ columns, rows, empty, getKey }: {
  columns: Column<T>[];
  rows: T[];
  empty?: string;
  getKey: (row: T, i: number) => string;
}) {
  if (!rows.length) {
    return <div className="tablewrap"><Empty title="Nothing to show">{empty ?? 'Nothing here yet.'}</Empty></div>;
  }
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>{columns.map((c) => (
            <th key={c.header} className={c.align === 'right' ? 'right' : ''} style={c.width ? { width: c.width } : undefined}>
              {c.header}
            </th>
          ))}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={getKey(r, i)}>
              {columns.map((c) => (
                <td key={c.header} className={c.align === 'right' ? 'right' : ''}>{c.cell(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="bar" style={{ marginTop: 12, justifyContent: 'space-between' }}>
      <span className="muted">Page {page} of {pages}</span>
      <span style={{ display: 'flex', gap: 6 }}>
        {page > 1 ? <Link className="btn" href={href(page - 1)}><IconChevronLeft size={14} /> Previous</Link> : null}
        {page < pages ? <Link className="btn" href={href(page + 1)}>Next <IconChevronRight size={14} /></Link> : null}
      </span>
    </div>
  );
}

/* ───────────────────────────── format ───────────────────────────── */

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return '—';
  return new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtMoney(amount: string | number | null | undefined, currency = 'INR'): string {
  if (amount === null || amount === undefined) return '—';
  const n = typeof amount === 'string' ? Number(amount) : amount;
  if (Number.isNaN(n)) return '—';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
}

export function relative(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const ms = Date.now() - new Date(d).getTime();
  const abs = Math.abs(ms);
  const day = 86_400_000;
  const unit: [number, Intl.RelativeTimeFormatUnit][] = [
    [day * 365, 'year'], [day * 30, 'month'], [day, 'day'], [3_600_000, 'hour'], [60_000, 'minute'],
  ];
  const rtf = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
  for (const [size, name] of unit) {
    if (abs >= size) return rtf.format(-Math.round(ms / size), name);
  }
  return 'just now';
}

export function StatusPill({ status }: { status: string | null | undefined }) {
  const s = (status ?? '').toLowerCase();
  const tone =
    ['paid', 'done', 'accepted', 'closed', 'completed', 'active', 'approved', 'enrolled'].includes(s) ? 'ok'
    : ['failed', 'missed', 'dead', 'rejected', 'cancelled', 'lost'].includes(s) ? 'danger'
    : ['pending', 'queued', 'open', 'ongoing', 'running', 'submitted', 'started', 'local'].includes(s) ? 'warn'
    : '';
  return <span className={`pill${tone ? ` ${tone}` : ''}`}>{status ?? '—'}</span>;
}
