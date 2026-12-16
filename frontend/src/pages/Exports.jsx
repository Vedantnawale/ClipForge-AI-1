import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Download, RefreshCw, Square, Trash2 } from 'lucide-react';
import { exportsApi, errorMessage } from '../api/client.js';
import { toast } from '../store/uiSlice.js';
import { EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../components/ui.jsx';
import { formatBytes, formatDuration, timeAgo } from '../utils/format.js';

export default function Exports() {
  const dispatch = useDispatch();
  const live = useSelector((s) => s.projects.exportsLive);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('');

  const load = useCallback(() => {
    exportsApi.list({ limit: 100, status: filter || undefined }).then((d) => { setData(d); setError(null); }).catch((e) => setError(errorMessage(e)));
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const items = (data?.exports || []).map((e) => ({ ...e, ...(live[e.id] || {}) }));
  const act = async (fn, msg) => { try { await fn(); if (msg) dispatch(toast.success(msg)); load(); } catch (e) { dispatch(toast.error(errorMessage(e))); } };

  return (
    <div className="page">
      <PageHeader title="Exports" subtitle="Every render you have requested. Downloads point at the real file on disk." actions={
        <select className="select select-bordered select-sm" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All</option>{['queued', 'processing', 'completed', 'failed', 'cancelled'].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      } />
      {error ? <ErrorState message={error} onRetry={load} /> : !data ? <LoadingState /> : items.length === 0 ? (
        <EmptyState icon={Download} title="No exports yet" message="Open a project, pick a clip and press Export." action="Go to dashboard" to="/app" />
      ) : (
        <div className="overflow-x-auto card-surface">
          <table className="table table-sm">
            <thead><tr><th>Clip</th><th>Status</th><th>Output</th><th>Created</th><th></th></tr></thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id}>
                  <td>
                    {e.composition ? <Link to={`/app/projects/${e.project}/timeline/${e.composition}`} className="font-medium hover:text-primary">{e.clipTitle || 'Timeline'} <span className="badge badge-ghost badge-xs">timeline</span></Link> : <Link to={`/app/clips/${e.clip}`} className="font-medium hover:text-primary">{e.clipTitle || 'Clip'}</Link>}
                    <div className="text-xs text-base-content/60">{e.settings?.editor?.aspectRatio} · {e.settings?.editor?.resolution} · {e.settings?.editor?.format}{e.settings?.editor?.captionsEnabled ? ' · captions' : ''}</div>
                  </td>
                  <td>
                    <StatusBadge status={e.status} />
                    {['queued', 'processing'].includes(e.status) && <progress className="progress progress-primary mt-1 h-1 w-24" value={e.progress} max="100" />}
                    {e.error && <div className="max-w-xs text-xs text-error">{e.error}</div>}
                  </td>
                  <td className="text-xs">{e.status === 'completed' ? `${e.width}×${e.height} · ${formatDuration(e.duration)} · ${formatBytes(e.sizeBytes)}` : '—'}</td>
                  <td className="text-xs">{timeAgo(e.createdAt)}</td>
                  <td className="whitespace-nowrap text-right">
                    {e.status === 'completed' && <a className="btn btn-primary btn-xs" href={exportsApi.downloadUrl(e.id)}><Download size={12} /> Download</a>}
                    {['failed', 'cancelled'].includes(e.status) && <button className="btn btn-outline btn-xs ml-1" onClick={() => act(() => exportsApi.retry(e.id), 'Export re-queued')}><RefreshCw size={12} /> Retry</button>}
                    {['queued', 'processing'].includes(e.status) && <button className="btn btn-outline btn-error btn-xs ml-1" onClick={() => act(() => exportsApi.cancel(e.id))}><Square size={12} /> Cancel</button>}
                    {!['queued', 'processing'].includes(e.status) && <button className="btn btn-ghost btn-xs ml-1 text-error" onClick={() => act(() => exportsApi.remove(e.id), 'Export deleted')} aria-label="Delete"><Trash2 size={12} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
