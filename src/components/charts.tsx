'use client';

// Small dependency-free SVG charts. Colors come from the validated palette in globals.css
// (--series-1 blue, --series-2 orange); text always uses ink colors, never the series color.

import { useState } from 'react';
import { useI18n } from '@/i18n/client';

const INK = '#52514e', MUTED = '#898781', GRID = '#e5e7eb', AXIS = '#c3c2b7';
const SERIES = ['var(--series-1)', 'var(--series-2)'];

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
const compact = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const full = (n: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n);

function Tooltip({ x, y, title, lines }: { x: number; y: number; title: string; lines: [string, string, string?][] }) {
  return (
    <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-md" style={{ left: `${x}%`, top: `${y}%` }}>
      <div className="mb-0.5 font-medium text-slate-900">{title}</div>
      {lines.map(([k, v, c]) => (
        <div key={k} className="flex items-center gap-1.5 whitespace-nowrap text-slate-600">
          {c && <span className="inline-block h-2 w-2 rounded-sm" style={{ background: c }} />}
          <span>{k}</span><span className="ml-auto pl-3 font-medium tabular-nums text-slate-900">{v}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ names }: { names: string[] }) {
  if (names.length < 2) return null;
  return (
    <div className="mb-2 flex gap-4 text-xs text-slate-600">
      {names.map((n, i) => <span key={n} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: SERIES[i] }} />{n}</span>)}
    </div>
  );
}

/** Vertical bars, one or two series sharing one axis. */
export function BarChart({ data, series, height = 220, xTitle }: { data: { label: string; values: number[] }[]; series: string[]; height?: number; xTitle?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720, H = height, L = 44, R = 8, T = 8, B = xTitle ? 40 : 26;
  const max = niceMax(Math.max(...data.flatMap((d) => d.values), 0));
  const band = (W - L - R) / Math.max(data.length, 1);
  const n = series.length;
  const barW = Math.max(2, Math.min(28, (band - 6) / n - 2));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return (
    <div>
      <Legend names={series} />
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={series.join(', ')}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth={1} />
              <text x={L - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill={MUTED}>{compact(t)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = L + band * i + band / 2;
            return (
              <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <rect x={L + band * i} y={T} width={band} height={H - T - B} fill={hover === i ? '#f1f5f9' : 'transparent'} />
                {d.values.map((v, s) => {
                  const h = Math.max(0, y(0) - y(v));
                  const x = cx - (n * barW + (n - 1) * 2) / 2 + s * (barW + 2);
                  const r = Math.min(4, barW / 2, h);
                  return <path key={s} fill={SERIES[s]} d={`M${x},${y(0)} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + barW - r} Q${x + barW},${y(v)} ${x + barW},${y(v) + r} V${y(0)} Z`} />;
                })}
                <text x={cx} y={H - B + 14} textAnchor="middle" fontSize={10} fill={INK}>{d.label}</text>
              </g>
            );
          })}
          {xTitle && <text x={(W + L) / 2} y={H - 4} textAnchor="middle" fontSize={10} fill={MUTED}>{xTitle}</text>}
        </svg>
        {hover !== null && (
          <Tooltip x={((L + band * hover + band / 2) / W) * 100} y={(y(Math.max(...data[hover].values)) / H) * 100 - 2}
            title={`${xTitle ? `${xTitle} ` : ''}${data[hover].label}`} lines={series.map((s, i) => [s, full(data[hover].values[i]), SERIES[i]])} />
        )}
      </div>
    </div>
  );
}

/** Horizontal bars for long category names; one or two series. */
export function HBarChart({ data, series }: { data: { label: string; values: number[] }[]; series: string[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(...data.flatMap((d) => d.values), 0));
  return (
    <div>
      <Legend names={series} />
      <div className="space-y-2">
        {data.map((d, i) => (
          <div key={d.label} className="relative grid grid-cols-[minmax(0,14rem)_1fr] items-center gap-3 rounded px-1 py-0.5 hover:bg-slate-50" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <div className="truncate text-xs text-slate-700" title={d.label}>{d.label}</div>
            <div className="space-y-0.5">
              {d.values.map((v, s) => (
                <div key={s} className="flex items-center gap-2">
                  <div className="h-2.5 rounded-r" style={{ width: `${Math.max(0.5, (v / max) * 88)}%`, background: SERIES[s] }} />
                  <span className="text-[11px] tabular-nums text-slate-600">{compact(v)}</span>
                </div>
              ))}
            </div>
            {hover === i && <Tooltip x={50} y={0} title={d.label} lines={series.map((s, k) => [s, full(d.values[k]), SERIES[k]])} />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Salary bands: a bar from min to max per grade with a tick at the midpoint. */
export function RangeChart({ data, height = 260 }: { data: { label: string; min: number; mid: number; max: number }[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const { t } = useI18n();
  const W = 720, H = height, L = 48, R = 8, T = 8, B = 40;
  const max = niceMax(Math.max(...data.map((d) => d.max), 0));
  const band = (W - L - R) / Math.max(data.length, 1);
  const barW = Math.min(22, band - 6);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('Salary range by grade')}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t * max)} y2={y(t * max)} stroke={t === 0 ? AXIS : GRID} />
            <text x={L - 6} y={y(t * max) + 3.5} textAnchor="end" fontSize={10} fill={MUTED}>{compact(t * max)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx = L + band * i + band / 2;
          const h = Math.max(3, y(d.min) - y(d.max));
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={L + band * i} y={T} width={band} height={H - T - B} fill={hover === i ? '#f1f5f9' : 'transparent'} />
              <rect x={cx - barW / 2} y={y(d.max) - (h === 3 ? 1.5 : 0)} width={barW} height={h} rx={3} fill={SERIES[0]} />
              <line x1={cx - barW / 2 - 2} x2={cx + barW / 2 + 2} y1={y(d.mid)} y2={y(d.mid)} stroke="#0b0b0b" strokeWidth={2} />
              <text x={cx} y={H - B + 14} textAnchor="middle" fontSize={10} fill={INK}>{d.label}</text>
            </g>
          );
        })}
        <text x={(W + L) / 2} y={H - 4} textAnchor="middle" fontSize={10} fill={MUTED}>{t('Grade — bar: minimum to maximum, line: midpoint')}</text>
      </svg>
      {hover !== null && (
        <Tooltip x={((L + band * hover + band / 2) / W) * 100} y={(y(data[hover].max) / H) * 100 - 2} title={t('Grade {g}', { g: data[hover].label })}
          lines={[[t('Maximum'), full(data[hover].max)], [t('Midpoint'), full(data[hover].mid)], [t('Minimum'), full(data[hover].min)]]} />
      )}
    </div>
  );
}
