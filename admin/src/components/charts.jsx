import { useState } from 'react';
import { num } from '../format.js';

/**
 * Small charts drawn with plain HTML / SVG. One series hue for amounts,
 * reserved status colours for good / failed, every value also readable as
 * text (label, tooltip or table row), thin marks with rounded data ends.
 */

export function Stat({ label, value, hint }) {
  return (
    <div className="card-surface">
      <div className="muted text-xs">{label}</div>
      <div className="mt-1 text-2xl font-semibold">{value}</div>
      {hint && <div className="muted mt-1 text-xs">{hint}</div>}
    </div>
  );
}

export function Empty({ children = 'No data in this period yet.' }) {
  return <p className="muted py-6 text-center text-sm">{children}</p>;
}

/** Ranked horizontal bars: `rows` = [{ name, value, note }]. The value is always printed. */
export function BarList({ rows, format = num, unit = '', color = 'var(--series-1)', empty }) {
  if (!rows?.length) return <Empty>{empty}</Empty>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="space-y-2" data-testid="bar-list">
      {rows.map((r) => (
        <li key={r.name} title={`${r.name}: ${format(r.value)}${unit ? ` ${unit}` : ''}`}>
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="truncate">{r.name}</span>
            <span className="shrink-0 tabular-nums">{format(r.value)}{r.note ? <span className="muted"> · {r.note}</span> : null}</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full" style={{ background: 'var(--chart-grid)' }}>
            <div className="h-1.5 rounded-full" style={{ width: r.value > 0 ? `${Math.max(1.5, (r.value / max) * 100)}%` : 0, background: color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Bars over days. `rows` = [{ day, ...values }], `series` = [{ key, label, color }]
 * stacked bottom-up with a 2px gap; hovering a day shows every number.
 */
export function DayBars({ rows, series, height = 150, formatDay = (d) => d, empty }) {
  const [hover, setHover] = useState(null);
  if (!rows?.length) return <Empty>{empty}</Empty>;
  const total = (r) => series.reduce((a, s) => a + (r[s.key] || 0), 0);
  const max = Math.max(...rows.map(total), 1);
  const ticks = [max, Math.round(max / 2), 0];
  const step = Math.max(1, Math.ceil(rows.length / 8));
  return (
    <div data-testid="day-bars">
      {series.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-3 text-xs">
          {series.map((s) => <span key={s.key} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />{s.label}</span>)}
        </div>
      )}
      <div className="flex gap-2">
        <div className="muted flex flex-col justify-between text-right text-[10px] tabular-nums" style={{ height }}>{ticks.map((t, i) => <span key={i}>{num(t)}</span>)}</div>
        <div className="relative flex-1">
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">{ticks.map((_, i) => <div key={i} className="border-t" style={{ borderColor: 'var(--chart-grid)' }} />)}</div>
          <div className="relative flex items-end gap-[2px]" style={{ height }} onMouseLeave={() => setHover(null)}>
            {rows.map((r, i) => (
              <div key={r.day} className="flex h-full min-w-0 flex-1 cursor-default flex-col-reverse items-center gap-[2px]" onMouseEnter={() => setHover(i)} style={{ opacity: hover === null || hover === i ? 1 : 0.55 }}>
                {series.map((s) => (r[s.key] > 0 ? <div key={s.key} className="w-full max-w-6 rounded-t" style={{ height: `${(r[s.key] / max) * 100}%`, minHeight: 2, background: s.color }} /> : null))}
              </div>
            ))}
          </div>
          {hover !== null && (
            <div className="pointer-events-none absolute -top-2 z-10 -translate-y-full rounded-lg border border-base-300 bg-base-100 px-2 py-1 text-xs shadow" style={{ left: `${Math.min(80, Math.max(0, (hover / rows.length) * 100))}%` }}>
              <div className="font-semibold">{formatDay(rows[hover].day)}</div>
              {series.map((s) => <div key={s.key} className="tabular-nums">{s.label}: {num(rows[hover][s.key] || 0)}</div>)}
              {rows[hover].extra && <div className="muted tabular-nums">{rows[hover].extra}</div>}
            </div>
          )}
        </div>
      </div>
      <div className="muted ml-8 mt-1 flex text-[10px]">{rows.map((r, i) => <span key={r.day} className="min-w-0 flex-1 truncate text-center">{i % step === 0 ? formatDay(r.day) : ''}</span>)}</div>
    </div>
  );
}

/** Funnel: each step as a bar with its count and the share of the step before it. */
export function Funnel({ steps }) {
  const max = Math.max(...steps.map((s) => s.count), 1);
  return (
    <ol className="space-y-2" data-testid="funnel">
      {steps.map((s, i) => {
        const prev = i ? steps[i - 1].count : null;
        return (
          <li key={s.step} title={`${s.step}: ${num(s.count)}`}>
            <div className="flex items-baseline justify-between text-xs">
              <span>{i + 1}. {s.step}</span>
              <span className="tabular-nums">{num(s.count)}{prev !== null && prev > 0 && s.count <= prev ? <span className="muted"> · {Math.round((s.count / prev) * 100)}% of the step before</span> : null}</span>
            </div>
            <div className="mt-1 h-3 rounded" style={{ background: 'var(--chart-grid)' }}><div className="h-3 rounded" style={{ width: s.count > 0 ? `${Math.max(1, (s.count / max) * 100)}%` : 0, background: 'var(--series-1)' }} /></div>
          </li>
        );
      })}
    </ol>
  );
}

export function Table({ columns, rows, empty = 'Nothing to show.', testId }) {
  if (!rows?.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto" data-testid={testId}>
      <table className="table table-sm">
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.right ? 'text-right' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id || r.name || r.path || i}>{columns.map((c) => <td key={c.key} className={`${c.right ? 'text-right tabular-nums' : ''} ${c.wrap ? '' : 'whitespace-nowrap'}`}>{c.render ? c.render(r) : r[c.key]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
