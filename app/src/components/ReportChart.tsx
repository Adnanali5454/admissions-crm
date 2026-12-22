/**
 * Report charts.
 *
 * Inline SVG, no charting library. Four shapes cover every chart type the previous CRM's
 * 25 reports used — and 21 of those 25 rendered as a plain table anyway, so the
 * table is the default and a chart has to earn its place.
 *
 * Everything inherits the theme through CSS variables, which is what lets the
 * same markup read correctly on the dark canvas and the light one without a
 * second palette to keep in step.
 */
import type { ReactElement } from 'react';

export interface ChartInput {
  /** Category labels, one per row. */
  labels: string[];
  /** One series per metric column. */
  series: { label: string; values: number[] }[];
}

const PALETTE = ['var(--accent)', 'var(--ok)', 'var(--warn)', 'var(--ink-3)', 'var(--danger)'];

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return Math.abs(n) >= 1000 ? n.toLocaleString('en-IN', { maximumFractionDigits: 0 })
    : String(Math.round(n * 100) / 100);
}

/** Horizontal bars. Reads well with long category names, which most of these are. */
function Bars({ input, stacked }: { input: ChartInput; stacked?: boolean }): ReactElement {
  const rows = input.labels.length;
  const H = Math.max(60, rows * 26 + 10);
  const W = 560, LABEL_W = 150, GAP = 6;
  const barH = Math.max(6, (H - 10) / rows - GAP);
  const totals = input.labels.map((_, i) =>
    stacked ? input.series.reduce((n, s) => n + (s.values[i] ?? 0), 0) : Math.max(...input.series.map((s) => s.values[i] ?? 0)));
  const max = Math.max(1, ...totals);
  const plot = W - LABEL_W - 40;

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={`${input.series.map((s) => s.label).join(' and ')} by ${rows} categories`}>
      {input.labels.map((label, i) => {
        const y = 5 + i * (barH + GAP);
        let offset = 0;
        return (
          <g key={`${label}-${i}`}>
            <text className="axis" x={LABEL_W - 8} y={y + barH * 0.72} textAnchor="end">
              {label.length > 22 ? `${label.slice(0, 21)}…` : label}
            </text>
            {input.series.map((s, si) => {
              const v = s.values[i] ?? 0;
              const w = Math.max(v > 0 ? 1.5 : 0, (v / max) * plot);
              const x = LABEL_W + (stacked ? offset : 0);
              const h = stacked ? barH : barH / input.series.length;
              const yy = stacked ? y : y + si * h;
              if (stacked) offset += w;
              return (
                <rect key={s.label} x={x} y={yy} width={w} height={Math.max(2, h - (stacked ? 0 : 1))}
                  rx="2" fill={PALETTE[si % PALETTE.length]} opacity={stacked ? 0.85 : 1}>
                  <title>{`${label} — ${s.label}: ${fmt(v)}`}</title>
                </rect>
              );
            })}
            <text className="axis" x={LABEL_W + (stacked ? offset : (input.series[0].values[i] ?? 0) / max * plot) + 6}
              y={y + barH * 0.72} textAnchor="start">
              {fmt(stacked ? totals[i] : input.series[0].values[i] ?? 0)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** A line per metric. For a trend, where the category axis is time. */
function Lines({ input }: { input: ChartInput }): ReactElement {
  const W = 560, H = 180, PAD_B = 22, PAD_T = 10, PAD_L = 4;
  const n = input.labels.length;
  const max = Math.max(1, ...input.series.flatMap((s) => s.values));
  const x = (i: number) => (n === 1 ? W / 2 : PAD_L + (i / (n - 1)) * (W - PAD_L * 2));
  const y = (v: number) => PAD_T + (1 - v / max) * (H - PAD_T - PAD_B);

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={`${input.series.map((s) => s.label).join(' and ')} over ${n} points`}>
      {[0, 0.5, 1].map((f) => (
        <line key={f} x1="0" x2={W} y1={y(max * f)} y2={y(max * f)}
          stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      ))}
      {input.series.map((s, si) => (
        <path key={s.label} fill="none" stroke={PALETTE[si % PALETTE.length]} strokeWidth="1.75"
          strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"
          d={s.values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
      ))}
      {input.labels.map((label, i) => (
        <rect key={`${label}-${i}`} x={x(i) - (W / Math.max(1, n)) / 2} y={0}
          width={W / Math.max(1, n)} height={H} fill="transparent">
          <title>{`${label} — ${input.series.map((s) => `${s.label}: ${fmt(s.values[i] ?? 0)}`).join(', ')}`}</title>
        </rect>
      ))}
      {n > 1 ? (
        <>
          <text className="axis" x="2" y={H - 6} textAnchor="start">{input.labels[0]}</text>
          <text className="axis" x={W - 2} y={H - 6} textAnchor="end">{input.labels[n - 1]}</text>
        </>
      ) : null}
      <text className="axis" x="2" y={y(max) + 10} textAnchor="start">{fmt(max)}</text>
    </svg>
  );
}

/**
 * A funnel.
 *
 * Each band is proportional to its own value and carries the drop from the band
 * above it — the drop is the only number anybody actually wants from a funnel,
 * and reading it off two adjacent widths is guesswork.
 */
function Funnel({ input }: { input: ChartInput }): ReactElement {
  const values = input.series[0]?.values ?? [];
  const W = 560, rowH = 34;
  const H = Math.max(60, values.length * rowH + 8);
  const max = Math.max(1, ...values);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Funnel by stage">
      {values.map((v, i) => {
        const w = Math.max(2, (v / max) * (W - 200));
        const prev = i > 0 ? values[i - 1] : null;
        const drop = prev && prev > 0 ? Math.round((1 - v / prev) * 100) : null;
        const y = 4 + i * rowH;
        return (
          <g key={`${input.labels[i]}-${i}`}>
            <text className="axis" x={142} y={y + 20} textAnchor="end">
              {(input.labels[i] ?? '').slice(0, 22)}
            </text>
            <rect x={150} y={y + 4} width={w} height={rowH - 12} rx="3" fill="var(--accent)" opacity={0.85}>
              <title>{`${input.labels[i]}: ${fmt(v)}`}</title>
            </rect>
            <text className="axis" x={150 + w + 8} y={y + 20} textAnchor="start">
              {fmt(v)}{drop !== null ? <tspan className="axis" opacity="0.7">{`  −${drop}%`}</tspan> : null}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Proportions of one whole. Only honest with a handful of slices, so it says so. */
function Donut({ input }: { input: ChartInput }): ReactElement {
  const values = input.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const R = 52, C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <svg className="chart" viewBox="0 0 560 140" role="img" aria-label="Share of total">
      <g transform="translate(70,70) rotate(-90)">
        {values.map((v, i) => {
          const frac = v / total;
          const dash = `${(frac * C).toFixed(2)} ${(C - frac * C).toFixed(2)}`;
          const el = (
            <circle key={`${input.labels[i]}-${i}`} r={R} fill="none" strokeWidth="18"
              stroke={PALETTE[i % PALETTE.length]} strokeDasharray={dash}
              strokeDashoffset={(-acc * C).toFixed(2)}>
              <title>{`${input.labels[i]}: ${fmt(v)} (${Math.round(frac * 100)}%)`}</title>
            </circle>
          );
          acc += frac;
          return el;
        })}
      </g>
      {values.slice(0, 8).map((v, i) => (
        <g key={`l${i}`} transform={`translate(160,${18 + i * 15})`}>
          <rect width="9" height="9" y="-8" rx="2" fill={PALETTE[i % PALETTE.length]} />
          <text className="axis" x="15" y="0">
            {(input.labels[i] ?? '').slice(0, 30)} — {fmt(v)} ({Math.round((v / total) * 100)}%)
          </text>
        </g>
      ))}
    </svg>
  );
}

export function ReportChart({ chartType, input }: { chartType: string; input: ChartInput }) {
  if (!input.labels.length || !input.series.length) return null;
  switch (chartType) {
    case 'bar': return <Bars input={input} />;
    case 'stacked-bar': return <Bars input={input} stacked />;
    case 'line': case 'multi-line': return <Lines input={input} />;
    case 'funnel': return <Funnel input={input} />;
    case 'donut': return <Donut input={input} />;
    default: return null;
  }
}
