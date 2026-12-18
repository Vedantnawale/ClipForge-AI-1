import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Download, FileText, Film, Play, Plus, RefreshCw, Save, Sparkles, Trash2, UploadCloud } from 'lucide-react';
import { clipsApi, metaApi, projectsApi, videosApi, errorMessage } from '../api/client.js';
import { toast } from '../store/uiSlice.js';
import { jobUpdated } from '../store/projectsSlice.js';
import { useRealtimeEvent } from '../realtime/useRealtime.js';
import JobPanel from '../components/JobPanel.jsx';
import ClipCard from '../components/ClipCard.jsx';
import TimelinesPanel from '../components/timeline/TimelinesPanel.jsx';
import { ConfirmButton, EmptyState, ErrorState, Field, LoadingState, PageHeader, Spinner, StatusBadge } from '../components/ui.jsx';
import { formatBytes, formatDuration, LANGUAGE_LABELS } from '../utils/format.js';
import LayoutPicker from '../components/LayoutPicker.jsx';

function SourcePanel({ project, onReplaced }) {
  const dispatch = useDispatch();
  const [progress, setProgress] = useState(null);
  const src = project.source;
  const upload = async (file) => {
    if (!file) return;
    try {
      setProgress(0);
      await videosApi.upload(project.id, file, (r) => setProgress(Math.round(r * 100)));
      dispatch(toast.success('Video uploaded'));
      onReplaced();
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setProgress(null); }
  };
  return (
    <div className="card-surface p-4">
      <h2 className="mb-3 flex items-center gap-2 font-semibold"><Film size={16} /> Source</h2>
      {src ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-base-content/60">File</dt><dd className="truncate" title={src.originalName}>{src.originalName}</dd>
          <dt className="text-base-content/60">Duration</dt><dd>{formatDuration(src.duration)}</dd>
          <dt className="text-base-content/60">Resolution</dt><dd>{src.width}×{src.height} @ {src.fps} fps</dd>
          <dt className="text-base-content/60">Size</dt><dd>{formatBytes(src.sizeBytes)} · {src.container?.split(',')[0]}</dd>
          <dt className="text-base-content/60">Audio</dt><dd>{src.hasAudio ? 'yes' : 'none'}</dd>
          {src.url && <><dt className="text-base-content/60">Origin</dt><dd className="truncate" title={src.url}>{src.url}</dd></>}
        </dl>
      ) : (
        <p className="text-sm text-base-content/60">{project.status === 'importing' ? 'Import in progress…' : 'No video attached yet.'}</p>
      )}
      {project.status !== 'processing' && project.status !== 'importing' && (
        <label className="btn btn-outline btn-sm mt-3">
          <UploadCloud size={14} /> {src ? 'Replace video' : 'Upload video'}
          <input type="file" accept="video/*,.mkv,.mov,.webm,.avi" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
        </label>
      )}
      {progress !== null && <progress className="progress progress-primary mt-2 w-full" value={progress} max="100" />}
    </div>
  );
}

function SettingsPanel({ project, onStart, busy, caps }) {
  const s = project.settings || {};
  const [form, setForm] = useState({ languageMode: s.languageMode || 'auto', clipCount: s.clipCount || 5, targetDuration: s.targetDuration || 45, minDuration: s.minDuration || 20, maxDuration: s.maxDuration || 75, aspectRatio: s.aspectRatio || '9:16', layout: s.layout || 'auto', captionsEnabled: s.captionsEnabled ?? true, transcriptDisplay: s.transcriptDisplay || 'auto' });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const canRun = project.source && !['processing', 'importing'].includes(project.status);
  const aiDown = caps && caps.aiService && !caps.aiService.available;
  return (
    <div className="card-surface p-4">
      <h2 className="mb-3 flex items-center gap-2 font-semibold"><Sparkles size={16} /> Analysis settings</h2>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Language"><select className="select select-bordered select-sm w-full" value={form.languageMode} onChange={(e) => set('languageMode', e.target.value)}>{Object.entries(LANGUAGE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Aspect ratio"><select className="select select-bordered select-sm w-full" value={form.aspectRatio} onChange={(e) => set('aspectRatio', e.target.value)}>{['9:16', '16:9', '1:1', '4:5', 'source'].map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
        <Field label="Clips"><input type="number" min="1" max="20" className="input input-bordered input-sm w-full" value={form.clipCount} onChange={(e) => set('clipCount', Number(e.target.value))} /></Field>
        <Field label="Target (s)"><input type="number" min="10" max="180" className="input input-bordered input-sm w-full" value={form.targetDuration} onChange={(e) => set('targetDuration', Number(e.target.value))} /></Field>
        <Field label="Min (s)"><input type="number" min="5" max="170" className="input input-bordered input-sm w-full" value={form.minDuration} onChange={(e) => set('minDuration', Number(e.target.value))} /></Field>
        <Field label="Max (s)"><input type="number" min="10" max="180" className="input input-bordered input-sm w-full" value={form.maxDuration} onChange={(e) => set('maxDuration', Number(e.target.value))} /></Field>
        <Field label="Caption script" hint="Auto = romanized Hinglish for Hindi/Hinglish speech"><select className="select select-bordered select-sm w-full" value={form.transcriptDisplay} onChange={(e) => set('transcriptDisplay', e.target.value)}><option value="auto">Auto (Hinglish for Hindi)</option><option value="original">Original script</option><option value="romanized">Romanized</option></select></Field>
        <label className="label cursor-pointer justify-start gap-2 self-end"><input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={form.captionsEnabled} onChange={(e) => set('captionsEnabled', e.target.checked)} /><span className="label-text text-sm">Animated captions</span></label>
        <div className="col-span-2">
          <div className="label pb-1"><span className="label-text font-medium">Layout</span></div>
          <LayoutPicker value={form.layout} onChange={(v) => set('layout', v)} compact />
        </div>
      </div>
      {aiDown && <div className="alert alert-warning mt-3 py-2 text-xs">AI service is not reachable. Start it (ai-service → uvicorn) before analysing; transcription will fail otherwise.</div>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn btn-primary btn-sm" disabled={!canRun || busy} onClick={() => onStart(form, 'analyze')}>{busy ? <Spinner /> : <Play size={14} />} {project.hasTranscript ? 'Re-run full analysis' : 'Analyse video'}</button>
        {project.hasTranscript && <button className="btn btn-outline btn-sm h-auto min-h-8 max-w-full py-1" disabled={!canRun || busy} onClick={() => onStart(form, 'regenerate')}><RefreshCw size={14} /> Regenerate clips (reuse transcript)</button>}
      </div>
      <p className="mt-2 text-xs text-base-content/60">Transcription runs on CPU; expect roughly 0.2–0.5× real time with the small model. Highlight selection is heuristic (not human-level understanding).</p>
    </div>
  );
}

function TranscriptPanel({ project }) {
  const dispatch = useDispatch();
  const [display, setDisplay] = useState(project.settings?.transcriptDisplay || 'auto');
  const [t, setT] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState([]);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => projectsApi.transcript(project.id, display).then(setT).catch(() => setT(null)), [project.id, display]);
  useEffect(() => { if (project.hasTranscript) load(); }, [project.hasTranscript, project.analysis?.generatedAt, load]);
  if (!project.hasTranscript) return null;
  const save = async () => {
    setSaving(true);
    try { await projectsApi.saveTranscript(project.id, draft); dispatch(toast.success('Transcript saved. Regenerate clips to apply it to captions.')); setEditing(false); load(); } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setSaving(false); }
  };
  return (
    <div className="card-surface p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><FileText size={16} /> Transcript</h2>
        {t && <span className="badge badge-ghost badge-sm">{t.language?.toUpperCase()} · {t.engine} {t.model} · {t.segments.length} segments · {t.display}</span>}
        <div className="ml-auto flex gap-2">
          <select className="select select-bordered select-xs" value={display} onChange={(e) => setDisplay(e.target.value)} disabled={editing}><option value="auto">Auto</option><option value="original">Original</option><option value="romanized">Romanized</option></select>
          {!editing ? <button className="btn btn-outline btn-xs" onClick={() => { setDraft(t?.segments.map((s) => ({ start: s.start, end: s.end, text: s.text })) || []); setDisplay('original'); setEditing(true); }} disabled={!t}>Edit</button> : (
            <>
              <button className="btn btn-primary btn-xs" onClick={save} disabled={saving}><Save size={12} /> Save</button>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditing(false)}>Cancel</button>
            </>
          )}
        </div>
      </div>
      {t?.display === 'romanized' && <p className="mb-2 text-xs text-base-content/60">Shown as romanized Hinglish (rule-based transliteration; English words are left untouched). Captions and exports use the same text.</p>}
      {!t ? <Spinner /> : (
        <ul className="scrollbar-thin max-h-80 space-y-1 overflow-auto text-sm">
          {(editing ? draft : t.segments).map((s, i) => (
            <li key={i} className="flex gap-2">
              <span className="w-16 shrink-0 font-mono text-xs text-base-content/50">{formatDuration(s.start)}</span>
              {editing ? <input className="input input-bordered input-xs w-full" value={s.text} onChange={(e) => setDraft((d) => d.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} /> : <span>{s.text}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function ProjectDetails() {
  const { projectId } = useParams();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const liveProjects = useSelector((s) => s.projects.items);
  const [data, setData] = useState(null);
  const [clips, setClips] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [caps, setCaps] = useState(null);
  const [manual, setManual] = useState({ start: '', end: '' });

  const load = useCallback(async () => {
    try {
      const d = await projectsApi.get(projectId);
      setData(d);
      if (d.activeJob) dispatch(jobUpdated(d.activeJob));
      setError(null);
      setClips(await projectsApi.clips(projectId));
    } catch (e) { setError(errorMessage(e)); }
  }, [projectId, dispatch]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { metaApi.capabilities().then(setCaps).catch(() => {}); }, []);
  useRealtimeEvent('project:update', (p) => { if (p.id === projectId) setData((d) => (d ? { ...d, project: { ...d.project, ...p } } : d)); });
  useRealtimeEvent('clips:changed', (e) => { if (e.projectId === projectId) projectsApi.clips(projectId).then(setClips).catch(() => {}); });
  useRealtimeEvent('clip:update', (c) => { if (c.project === projectId) setClips((list) => (list ? list.map((x) => (x.id === c.id ? c : x)) : list)); });
  useRealtimeEvent('job:update', (j) => {
    if (j.project !== projectId) return;
    setData((d) => (d ? { ...d, activeJob: ['queued', 'running'].includes(j.status) ? j : d.activeJob?.id === j.id ? j : d.activeJob } : d));
    if (['completed', 'failed', 'cancelled'].includes(j.status)) load();
  });

  // Fallback polling while a job is active and the socket is offline.
  const connected = useSelector((s) => s.ui.socketConnected);
  const active = data?.activeJob && ['queued', 'running'].includes(data.activeJob.status);
  useEffect(() => {
    if (!active || connected) return undefined;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [active, connected, load]);

  const project = useMemo(() => {
    if (!data) return null;
    const live = liveProjects.find((p) => p.id === projectId);
    return live ? { ...data.project, ...live } : data.project;
  }, [data, liveProjects, projectId]);

  const start = async (settings, type) => {
    setBusy(true);
    try {
      const res = type === 'regenerate' ? await projectsApi.regenerate(projectId, settings) : await projectsApi.analyze(projectId, settings);
      dispatch(jobUpdated(res.job));
      setData((d) => ({ ...d, project: res.project, activeJob: res.job }));
      dispatch(toast.info('Processing started'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setBusy(false); }
  };

  const exportClip = async (clip) => {
    try { await clipsApi.exportClip(clip.id, {}); dispatch(toast.success(`Export queued for "${clip.title}"`)); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const exportAll = async () => {
    try { const r = await projectsApi.exportAll(projectId, {}); dispatch(toast.success(`${r.exports.length} exports queued${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`)); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const deleteClip = async (clip) => {
    if (!window.confirm(`Delete clip "${clip.title}"?`)) return;
    try { await clipsApi.remove(clip.id); setClips((l) => l.filter((c) => c.id !== clip.id)); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const addManual = async () => {
    const toSec = (v) => v.split(':').reduce((a, n) => a * 60 + Number(n), 0);
    try {
      const clip = await projectsApi.createClip(projectId, { start: toSec(manual.start), end: toSec(manual.end) });
      setClips((l) => [...(l || []), clip]);
      setManual({ start: '', end: '' });
      dispatch(toast.success('Manual clip added'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const remove = async () => {
    try { await projectsApi.remove(projectId); dispatch(toast.success('Project deleted')); navigate('/app'); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };

  if (error) return <div className="page"><ErrorState message={error} onRetry={load} /></div>;
  if (!project) return <LoadingState label="Loading project…" />;

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ label: 'Dashboard', to: '/app' }, { label: project.title }]}
        title={<span className="flex flex-wrap items-center gap-3">{project.title} <StatusBadge status={project.status} /></span>}
        subtitle={project.description || (project.source ? `${formatDuration(project.source.duration)} · ${LANGUAGE_LABELS[project.settings?.languageMode]}` : 'Attach a video to get started')}
        actions={
          <>
            {clips?.length > 0 && <button className="btn btn-outline btn-sm" onClick={exportAll}><Download size={14} /> Export all</button>}
            <ConfirmButton onConfirm={remove} confirmLabel="Delete project" className="btn btn-ghost btn-sm text-error"><Trash2 size={14} /> Delete</ConfirmButton>
          </>
        }
      />

      {project.lastError && project.status === 'failed' && <div className="alert alert-error mb-4 text-sm">{project.lastError}</div>}
      {(data.activeJob || data.lastJob) && <div className="mb-6"><JobPanel job={data.activeJob || data.lastJob} compact={!data.activeJob} /></div>}

      <div className="grid gap-4 lg:grid-cols-2">
        <SourcePanel project={project} onReplaced={load} />
        <SettingsPanel project={project} onStart={start} busy={busy} caps={caps} />
      </div>

      <div className="mt-4"><TranscriptPanel project={project} /></div>

      <section className="mt-8">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold">Clips {clips ? `(${clips.length})` : ''}</h2>
          {project.analysis && <span className="badge badge-ghost badge-sm" title={project.analysis.notes}>{project.analysis.method} · {project.analysis.candidateCount} candidates</span>}
          {project.source && (
            <div className="ml-auto flex flex-wrap items-center gap-1">
              <input className="input input-bordered input-xs w-20" placeholder="m:ss" value={manual.start} onChange={(e) => setManual({ ...manual, start: e.target.value })} />
              <span className="text-xs">→</span>
              <input className="input input-bordered input-xs w-20" placeholder="m:ss" value={manual.end} onChange={(e) => setManual({ ...manual, end: e.target.value })} />
              <button className="btn btn-outline btn-xs" onClick={addManual} disabled={!manual.start || !manual.end}><Plus size={12} /> Manual clip</button>
            </div>
          )}
        </div>
        {!clips ? <LoadingState /> : clips.length === 0 ? (
          <EmptyState icon={Sparkles} title="No clips yet" message={project.source ? 'Run the analysis to let ClipForge pick highlights, or add a manual clip with start/end times.' : 'Upload a video first.'} />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{clips.map((c) => <ClipCard key={c.id} clip={c} onExport={exportClip} onDelete={deleteClip} />)}</div>
        )}
      </section>
      <TimelinesPanel project={project} clips={clips || []} />
      <p className="mt-6 text-xs text-base-content/50">Exports are listed on the <Link to="/app/exports" className="link">Exports</Link> page.</p>
    </div>
  );
}
