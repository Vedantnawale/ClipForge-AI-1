import { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Loader2, Square, XCircle } from 'lucide-react';
import { jobsApi, errorMessage } from '../api/client.js';
import { toast } from '../store/uiSlice.js';
import { jobUpdated } from '../store/projectsSlice.js';
import { StatusBadge } from './ui.jsx';
import { timeAgo } from '../utils/format.js';

const STAGES = ['extract_audio', 'transcribe', 'silence', 'analyze', 'preview'];
const STAGE_SHORT = { extract_audio: 'Audio', transcribe: 'Transcribe', silence: 'Pauses', analyze: 'Highlights', preview: 'Previews', download: 'Download', probe: 'Probe', render: 'Render' };

/**
 * Truthful, stage-based progress for one ProcessingJob. Live data comes from
 * Socket.IO (store.projects.jobs); when the socket is offline it polls.
 */
export default function JobPanel({ job: initial, compact = false }) {
  const dispatch = useDispatch();
  const live = useSelector((s) => (initial ? s.projects.jobs[initial.id] : null));
  const connected = useSelector((s) => s.ui.socketConnected);
  const job = live ? { ...initial, ...live } : initial;
  const [showLogs, setShowLogs] = useState(!compact);
  const active = job && ['queued', 'running'].includes(job.status);

  useEffect(() => {
    if (!job?.id || !active || connected) return undefined;
    const t = setInterval(() => jobsApi.get(job.id).then((j) => dispatch(jobUpdated(j))).catch(() => {}), 2500);
    return () => clearInterval(t);
  }, [job?.id, active, connected, dispatch]);

  if (!job) return null;

  const cancel = async () => {
    try { await jobsApi.cancel(job.id); toast.info('Cancellation requested'); } catch (err) { dispatch(toast.error(errorMessage(err))); }
  };

  const stageList = job.type === 'import' ? ['download', 'probe'] : job.type === 'export' ? ['render'] : job.type === 'preview' ? ['preview'] : STAGES;
  const stageIdx = stageList.indexOf(job.stage);
  const Icon = job.status === 'completed' ? CheckCircle2 : job.status === 'failed' ? XCircle : job.status === 'cancelled' ? AlertCircle : Loader2;
  const iconCls = job.status === 'completed' ? 'text-success' : job.status === 'failed' ? 'text-error' : job.status === 'cancelled' ? 'text-warning' : 'animate-spin text-primary';

  return (
    <div className="card-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Icon size={20} className={iconCls} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold capitalize">{job.type}</span>
            <StatusBadge status={job.status} />
            {job.cancelRequested && active && <span className="badge badge-warning badge-sm">cancelling…</span>}
            {job.attempts > 1 && <span className="badge badge-ghost badge-sm">attempt {job.attempts}/{job.maxAttempts}</span>}
          </div>
          <div className="text-sm text-base-content/70">{job.stageLabel}{job.heartbeatAt && active ? ` · last update ${timeAgo(job.heartbeatAt)}` : ''}</div>
        </div>
        {active && (
          <button className="btn btn-outline btn-error btn-xs" onClick={cancel} disabled={job.cancelRequested}><Square size={12} /> Cancel</button>
        )}
      </div>

      <div className="mt-3">
        <progress className={`progress w-full ${job.status === 'failed' ? 'progress-error' : job.status === 'completed' ? 'progress-success' : 'progress-primary'}`} value={job.progress} max="100" />
        <div className="mt-1 flex justify-between text-xs text-base-content/60">
          <span>{job.progress}%</span>
          {stageList.length > 1 && (
            <ul className="steps steps-horizontal text-[10px]">
              {stageList.map((s, i) => (
                <li key={s} className={`step ${i < stageIdx || job.status === 'completed' ? 'step-primary' : i === stageIdx && active ? 'step-primary' : ''}`} data-content={i < stageIdx || job.status === 'completed' ? '✓' : i + 1}>{STAGE_SHORT[s] || s}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {job.error && (
        <div className="alert alert-error mt-3 py-2 text-sm">
          <div>
            <div className="font-medium">{job.error.message}</div>
            {job.error.details && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap text-xs opacity-80">{job.error.details}</pre>}
          </div>
        </div>
      )}

      {job.logs?.length > 0 && (
        <div className="mt-3">
          <button className="btn btn-ghost btn-xs" onClick={() => setShowLogs((v) => !v)}>
            {showLogs ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Logs ({job.logs.length})
          </button>
          {showLogs && (
            <ul className="scrollbar-thin mt-1 max-h-48 overflow-auto rounded-lg bg-base-300/60 p-2 font-mono text-xs">
              {job.logs.map((l, i) => (
                <li key={i} className={l.level === 'error' ? 'text-error' : l.level === 'warn' ? 'text-warning' : ''}>
                  <span className="opacity-50">{new Date(l.ts).toLocaleTimeString()}</span> {l.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
