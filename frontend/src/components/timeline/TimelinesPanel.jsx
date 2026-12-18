import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { Clapperboard, Plus, Trash2 } from 'lucide-react';
import { compositionsApi, errorMessage } from '../../api/client.js';
import { toast } from '../../store/uiSlice.js';
import { useRealtimeEvent } from '../../realtime/useRealtime.js';
import { Spinner } from '../ui.jsx';
import { formatDuration, timeAgo } from '../../utils/format.js';

/** "Timelines" section of the project page: list, create (from all clips or empty), open, delete. */
export default function TimelinesPanel({ project, clips }) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => compositionsApi.list(project.id).then(setList).catch(() => setList([])), [project.id]);
  useEffect(() => { load(); }, [load]);
  useRealtimeEvent('composition:update', (c) => { if (c.project === project.id) load(); });

  const create = async (withClips) => {
    setBusy(true);
    try {
      const comp = await compositionsApi.create({ projectId: project.id, clipIds: withClips ? clips.map((c) => c.id) : [] });
      navigate(`/app/projects/${project.id}/timeline/${comp.id}`);
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setBusy(false); }
  };
  const remove = async (comp) => {
    if (!window.confirm(`Delete timeline "${comp.title}"?`)) return;
    try { await compositionsApi.remove(comp.id); setList((l) => l.filter((c) => c.id !== comp.id)); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };

  if (!project.source) return null;
  return (
    <section className="mt-8" data-testid="timelines">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold"><Clapperboard size={18} /> Timelines {list ? `(${list.length})` : ''}</h2>
        <div className="ml-auto flex flex-wrap gap-2">
          {clips.length > 0 && <button className="btn btn-primary btn-xs" onClick={() => create(true)} disabled={busy}>{busy ? <Spinner /> : <Plus size={12} />} New from all clips</button>}
          <button className="btn btn-outline btn-xs" onClick={() => create(false)} disabled={busy}><Plus size={12} /> New empty timeline</button>
        </div>
      </div>
      <p className="mb-3 text-xs text-base-content/60">Join clips in any order, insert extra video, add music and sound effects, and put transitions on the cuts. Each timeline exports as one video.</p>
      {!list ? <Spinner /> : list.length === 0 ? (
        <div className="card-surface p-4 text-sm text-base-content/60">No timelines yet.</div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <div key={c.id} className="card-surface flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <Link to={`/app/projects/${project.id}/timeline/${c.id}`} className="block truncate font-medium hover:text-primary">{c.title}</Link>
                <div className="text-xs text-base-content/60">{c.summary ? `${c.summary.items} item${c.summary.items === 1 ? '' : 's'} · ${c.summary.transitions} transition${c.summary.transitions === 1 ? '' : 's'} · ${formatDuration(c.summary.duration)}` : ''} · {c.aspectRatio} · edited {timeAgo(c.updatedAt)}</div>
              </div>
              <button className="btn btn-ghost btn-xs text-error" onClick={() => remove(c)} aria-label="Delete timeline"><Trash2 size={12} /></button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
