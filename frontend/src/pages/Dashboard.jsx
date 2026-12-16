import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Film, Plus, Search } from 'lucide-react';
import { fetchProjects } from '../store/projectsSlice.js';
import { jobsApi } from '../api/client.js';
import ProjectCard from '../components/ProjectCard.jsx';
import { EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../components/ui.jsx';
import { useRealtimeEvent } from '../realtime/useRealtime.js';
import { timeAgo } from '../utils/format.js';

export default function Dashboard() {
  const dispatch = useDispatch();
  const { items, total, status, error } = useSelector((s) => s.projects);
  const liveJobs = useSelector((s) => s.projects.jobs);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [recentJobs, setRecentJobs] = useState([]);

  const load = useCallback(() => dispatch(fetchProjects({ q: q || undefined, status: statusFilter || undefined, limit: 24 })), [dispatch, q, statusFilter]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { jobsApi.list({ limit: 8 }).then(setRecentJobs).catch(() => {}); }, [liveJobs]);
  useRealtimeEvent('project:update', () => { if (!q && !statusFilter) load(); });
  useRealtimeEvent('clips:changed', () => load());

  return (
    <div className="page">
      <PageHeader title="Dashboard" subtitle={`${total} project${total === 1 ? '' : 's'}`} actions={<Link to="/app/new" className="btn btn-primary btn-sm"><Plus size={16} /> New project</Link>} />

      <div className="mb-4 flex flex-wrap gap-2">
        <label className="input input-bordered input-sm flex items-center gap-2">
          <Search size={14} />
          <input className="grow" placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select className="select select-bordered select-sm" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          {['draft', 'ready', 'processing', 'completed', 'failed'].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div>
          {status === 'loading' && items.length === 0 ? <LoadingState /> : error ? <ErrorState message={error} onRetry={load} /> : items.length === 0 ? (
            <EmptyState icon={Film} title={q || statusFilter ? 'No matching projects' : 'No projects yet'} message={q || statusFilter ? 'Try a different search or filter.' : 'Create a project, upload a video and let ClipForge find the highlights.'} action={!q && !statusFilter ? 'Create your first project' : undefined} to="/app/new" />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{items.map((p) => <ProjectCard key={p.id} project={p} />)}</div>
          )}
        </div>
        <aside className="card-surface h-fit p-4">
          <h2 className="mb-3 font-semibold">Recent jobs</h2>
          {recentJobs.length === 0 ? <p className="text-sm text-base-content/60">No jobs yet.</p> : (
            <ul className="space-y-2">
              {recentJobs.map((j) => {
                const live = liveJobs[j.id] || {};
                const job = { ...j, ...live };
                return (
                  <li key={job.id} className="rounded-lg bg-base-300/50 p-2 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <Link to={`/app/projects/${job.project}`} className="line-clamp-1 font-medium hover:text-primary">{j.projectTitle || 'Project'}</Link>
                      <StatusBadge status={job.status} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-base-content/60">
                      <span className="capitalize">{job.type} · {job.stageLabel}</span>
                      <span>{timeAgo(job.updatedAt)}</span>
                    </div>
                    {['queued', 'running'].includes(job.status) && <progress className="progress progress-primary mt-1 h-1 w-full" value={job.progress} max="100" />}
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
