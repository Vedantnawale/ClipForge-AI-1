import { Link } from 'react-router-dom';
import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { STATUS_STYLES } from '../utils/format.js';

export function Spinner({ className = '' }) {
  return <Loader2 className={`animate-spin ${className}`} size={18} />;
}

export function LoadingState({ label = 'Loading…' }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-base-content/60">
      <Spinner /> <span>{label}</span>
    </div>
  );
}

export function ErrorState({ title = 'Something went wrong', message, onRetry }) {
  return (
    <div className="card-surface flex flex-col items-center gap-3 p-8 text-center">
      <AlertTriangle className="text-error" size={32} />
      <h3 className="text-lg font-semibold">{title}</h3>
      {message && <p className="max-w-md text-sm text-base-content/70">{message}</p>}
      {onRetry && (
        <button className="btn btn-sm btn-outline" onClick={onRetry}>
          <RefreshCw size={14} /> Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, message, action, to }) {
  return (
    <div className="card-surface flex flex-col items-center gap-3 p-10 text-center">
      <div className="rounded-full bg-base-300 p-4"><Icon size={28} className="text-base-content/60" /></div>
      <h3 className="text-lg font-semibold">{title}</h3>
      {message && <p className="max-w-md text-sm text-base-content/70">{message}</p>}
      {action && to && <Link to={to} className="btn btn-primary btn-sm mt-2">{action}</Link>}
      {action && !to && action}
    </div>
  );
}

export function StatusBadge({ status, className = '' }) {
  return <span className={`badge badge-sm capitalize ${STATUS_STYLES[status] || 'badge-ghost'} ${className}`}>{status}</span>;
}

export function PageHeader({ title, subtitle, actions, crumbs }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {crumbs && (
          <div className="breadcrumbs mb-1 text-xs text-base-content/60">
            <ul>{crumbs.map((c, i) => <li key={i}>{c.to ? <Link to={c.to}>{c.label}</Link> : c.label}</li>)}</ul>
          </div>
        )}
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-base-content/70">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Field({ label, hint, error, children }) {
  return (
    <label className="form-control w-full">
      {label && <div className="label pb-1"><span className="label-text font-medium">{label}</span></div>}
      {children}
      {(hint || error) && (
        <div className="label pt-1">
          <span className={`label-text-alt ${error ? 'text-error' : 'text-base-content/60'}`}>{error || hint}</span>
        </div>
      )}
    </label>
  );
}

export function ConfirmButton({ className = 'btn btn-error btn-sm', confirmLabel = 'Confirm', children, onConfirm, disabled }) {
  return (
    <details className="dropdown dropdown-end">
      <summary className={`${className} ${disabled ? 'btn-disabled' : ''}`}>{children}</summary>
      <div className="dropdown-content z-20 mt-1 w-56 rounded-box border border-base-300 bg-base-200 p-3 shadow-lg">
        <p className="mb-2 text-sm">Are you sure? This cannot be undone.</p>
        <button type="button" className="btn btn-error btn-sm w-full" onClick={(e) => { e.preventDefault(); e.currentTarget.closest('details').removeAttribute('open'); onConfirm(); }}>{confirmLabel}</button>
      </div>
    </details>
  );
}
