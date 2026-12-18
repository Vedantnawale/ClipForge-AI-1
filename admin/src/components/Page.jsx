import { RefreshCw, TriangleAlert } from 'lucide-react';

export const RANGES = [{ days: 1, label: 'Today' }, { days: 7, label: '7 days' }, { days: 30, label: '30 days' }, { days: 90, label: '90 days' }, { days: 365, label: '1 year' }];

/** Page frame: title, the period picker (when the page has one), reload, and the loading / error states. */
export default function Page({ title, hint, days, onDays, state, children }) {
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">{title}</h1>
          {hint && <p className="muted text-sm">{hint}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onDays && (
            <div className="join max-w-full overflow-x-auto" role="group" aria-label="Period">
              {RANGES.map((r) => <button key={r.days} type="button" className={`btn btn-xs join-item ${days === r.days ? 'btn-primary' : 'btn-outline'}`} onClick={() => onDays(r.days)}>{r.label}</button>)}
            </div>
          )}
          <button type="button" className="btn btn-ghost btn-xs" onClick={state.reload} disabled={state.loading} title="Load again"><RefreshCw size={13} className={state.loading ? 'animate-spin' : ''} /> Refresh</button>
        </div>
      </div>
      {state.error && <div className="alert alert-error mb-4 text-sm"><TriangleAlert size={16} /> {state.error}</div>}
      {!state.data && state.loading && <p className="muted py-10 text-center text-sm">Loading…</p>}
      {state.data && children(state.data)}
    </div>
  );
}

export function Card({ title, hint, children, className = '' }) {
  return (
    <section className={`card-surface ${className}`}>
      <h2 className="card-title-sm">{title}{hint && <span className="muted ml-2 font-normal">{hint}</span>}</h2>
      {children}
    </section>
  );
}
