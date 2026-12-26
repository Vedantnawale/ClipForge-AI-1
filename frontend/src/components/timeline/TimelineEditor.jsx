import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Clapperboard, Download, Pause, Play, Redo2, Save, Scissors, SkipBack, Trash2, Undo2, ZoomIn, ZoomOut, Film } from 'lucide-react';
import { compositionsApi, projectsApi, assetsApi, errorMessage } from '../../api/client.js';
import { toast } from '../../store/uiSlice.js';
import { useRealtimeEvent } from '../../realtime/useRealtime.js';
import { ErrorState, Field, LoadingState, PageHeader, Spinner, StatusBadge } from '../ui.jsx';
import LayoutCanvas from '../LayoutCanvas.jsx';
import Tracks from './Tracks.jsx';
import Inspector from './Inspector.jsx';
import AssetPanel from './AssetPanel.jsx';
import { formatDuration, timeAgo } from '../../utils/format.js';
import { computeLayoutAt, computeLayout } from '../../utils/layout.js';
import { THEMES, THEME_CATEGORIES, getTheme, applyTheme } from '../../../../shared/themes/index.js';
import { timelinePositions, videoItemAt, hostItemAt, splitVideoItem, splitAttachment, setAttachments, removeAttachment, attachmentsOf, attachmentCounts, newId, itemDuration, toPatch, isExtended, clampTransition, ATTACHMENT_LABEL } from '../../utils/timeline.js';
import { newAttachment, assetsFor } from './ClipExtras.jsx';
import OverlayVideo from './OverlayVideo.jsx';

/**
 * Timeline editor for a composition: a video track of items (clips, uploaded
 * videos, ranges of the source) with transitions on every cut. Each item owns
 * its overlays, music and sound effects, edited in the inspector when the item
 * is selected (`selected.sub` is the open extra). Edits are kept in local
 * state with undo/redo and saved as one PATCH. The scrub preview draws the
 * active video item through the same layout maths as the clip editor; "Render
 * preview" makes FFmpeg render the real thing at 480p (transitions, music,
 * overlays, fades), and Export renders the full-quality file.
 */
const FORMAT_OPTIONS = ['mp4', 'webm'];
const RESOLUTIONS = ['480p', '720p', '1080p', '2160p'];
const RATIOS = ['9:16', '16:9', '1:1', '4:5'];
const DEFAULT_SOURCE_RANGE = 10;

/**
 * Props: `compositionId`; `embedded` (inside the clip editor: no page header, no output card, no exports list,
 * exports/delete handled by the parent); `reloadKey` (re-fetch when it changes, e.g. after the clip's range was saved);
 * `onState({ dirty, extended, summary })` for the parent. Ref: `{ save(), isDirty(), isExtended() }`.
 */
const TimelineEditor = forwardRef(function TimelineEditor({ compositionId, embedded = false, reloadKey = '', onState }, ref) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const liveExports = useSelector((s) => s.projects.exportsLive);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [comp, setComp] = useState(null);
  const [history, setHistory] = useState([]);
  const [future, setFuture] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pxPerSec, setPxPerSec] = useState(40);
  const [mode, setMode] = useState('scrub'); // 'scrub' (live canvas) | 'rendered' (preview mp4)
  const [exports, setExports] = useState([]);
  const [previewBusy, setPreviewBusy] = useState(false);
  const videoRef = useRef(null);
  const renderedRef = useRef(null);
  const [videoSrc, setVideoSrc] = useState(null);

  const load = useCallback(async () => {
    try {
      const d = await compositionsApi.get(compositionId);
      setData(d);
      setComp(d.composition);
      setHistory([]); setFuture([]); setDirty(false);
      if (!embedded) setExports(await compositionsApi.exports(compositionId));
    } catch (e) { setError(errorMessage(e)); }
  }, [compositionId, embedded, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useRealtimeEvent('composition:update', (c) => {
    if (c.id !== compositionId) return;
    // Preview status changes come from the worker; keep local edits, take the preview/version fields.
    setComp((cur) => (cur ? { ...cur, preview: c.preview, ...(dirty ? {} : { version: c.version }) } : cur));
    setData((d) => (d ? { ...d, composition: { ...d.composition, ...c } } : d));
  });
  useRealtimeEvent('export:update', (e) => { if (e.composition === compositionId) setExports((list) => (list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [e, ...list])); });

  const ctx = useMemo(() => (data ? { project: data.project, clips: data.clips, assets: data.assets } : null), [data]);

  // ---- undo / redo ----
  const change = useCallback((next, _label) => {
    setComp((cur) => { setHistory((h) => [...h.slice(-60), cur]); return next; });
    setFuture([]);
    setDirty(true);
  }, []);
  const undo = useCallback(() => { setHistory((h) => { if (!h.length) return h; const prev = h[h.length - 1]; setComp((cur) => { setFuture((f) => [cur, ...f]); return prev; }); setDirty(true); return h.slice(0, -1); }); }, []);
  const redo = useCallback(() => { setFuture((f) => { if (!f.length) return f; const next = f[0]; setComp((cur) => { setHistory((h) => [...h, cur]); return next; }); setDirty(true); return f.slice(1); }); }, []);
  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === 's' && !e.ctrlKey) { splitAtPlayhead(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { removeSelected(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- derived ----
  const { positions, duration } = useMemo(() => (comp ? timelinePositions(comp.video, comp.transitions) : { positions: [], duration: 0 }), [comp]);
  const extended = useMemo(() => isExtended(comp), [comp]);
  useEffect(() => { if (comp && onState) onState({ dirty, extended, summary: { items: comp.video.length, transitions: comp.transitions.length, duration, ...attachmentCounts(comp) } }); }, [comp, dirty, extended, duration, onState]);
  const active = useMemo(() => (comp ? videoItemAt(comp, playhead) : null), [comp, playhead]);
  const activeSrc = useMemo(() => {
    if (!active || !ctx) return null;
    const it = active.item;
    if (it.kind === 'asset') return assetsApi.streamUrl(it.asset);
    return projectsApi.sourceUrl(ctx.project.id);
  }, [active, ctx]);
  const activeMedia = useMemo(() => {
    if (!active || !ctx) return null;
    const it = active.item;
    if (it.kind === 'asset') { const a = ctx.assets.find((x) => x.id === it.asset); return a ? { width: a.width || 1280, height: a.height || 720, duration: a.duration } : null; }
    return ctx.project.source;
  }, [active, ctx]);
  const layout = useMemo(() => {
    if (!comp || !activeMedia) {
      if (!comp || !ctx?.project?.source) return null;
      return computeLayout(ctx.project.source, { layout: 'fill', aspectRatio: comp.aspectRatio, resolution: comp.resolution });
    }
    const it = active.item;
    const opts = { aspectRatio: comp.aspectRatio, resolution: comp.resolution };
    if (it.kind === 'clip' && (!it.layout || it.layout === 'inherit')) {
      const clip = ctx.clips.find((c) => c.id === it.clip);
      if (clip?.framing) return computeLayoutAt(activeMedia, clip.framing, active.mediaTime, { ...opts, focusX: clip.editor?.focusX, focusY: clip.editor?.focusY });
    }
    return computeLayout(activeMedia, { ...opts, layout: it.layout && it.layout !== 'inherit' ? it.layout : 'fill', regions: it.regions || [] });
  }, [comp, active, activeMedia, ctx]);

  // keep the hidden <video> on the right media + time while scrubbing
  useEffect(() => {
    if (mode !== 'scrub') return;
    const v = videoRef.current;
    if (!v || !active) return;
    if (activeSrc !== videoSrc) { setVideoSrc(activeSrc); return; }
    if (!playing && Math.abs(v.currentTime - active.mediaTime) > 0.08) v.currentTime = active.mediaTime;
  }, [active, activeSrc, videoSrc, playing, mode]);

  // playback across items: advance the playhead with the active item's video, jump to the next item at its end
  useEffect(() => {
    if (!playing || mode !== 'scrub') return undefined;
    let raf;
    const tick = () => {
      const v = videoRef.current;
      if (v && active) {
        const t = active.position.start + (v.currentTime - active.item.in);
        if (v.currentTime >= active.item.out - 0.03 || v.ended) {
          const next = positions[active.index + 1];
          if (next) { setPlayhead(next.start + 0.001); } else { setPlaying(false); v.pause(); setPlayhead(duration); }
        } else setPlayhead(Math.max(active.position.start, t));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, active, positions, duration, mode]);
  useEffect(() => {
    // after a jump to another item, (re)start playback once the video is ready
    if (!playing || mode !== 'scrub') return undefined;
    const v = videoRef.current;
    if (!v || !active) return undefined;
    const go = () => { if (Math.abs(v.currentTime - active.mediaTime) > 0.25) v.currentTime = active.mediaTime; v.play().catch(() => {}); };
    if (v.readyState >= 2 && v.src.endsWith(activeSrc)) go(); else { v.addEventListener('loadeddata', go, { once: true }); return () => v.removeEventListener('loadeddata', go); }
    return undefined;
  }, [active?.index, playing, mode, videoSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  const seekTo = (t) => { setPlayhead(Math.max(0, Math.min(duration, t))); if (mode === 'rendered' && renderedRef.current) renderedRef.current.currentTime = t; };
  const togglePlay = () => {
    if (mode === 'rendered') { const r = renderedRef.current; if (!r) return; if (r.paused) { r.play(); setPlaying(true); } else { r.pause(); setPlaying(false); } return; }
    const v = videoRef.current; if (!v || !active) return;
    if (playing) { v.pause(); setPlaying(false); return; }
    if (playhead >= duration - 0.05) setPlayhead(0);
    setPlaying(true);
  };

  // ---- editing helpers ----
  /**
   * Adds media. `track` is 'video' (insert on the video track) or one of
   * 'overlay' | 'music' | 'sfx' (attach to a clip). The target clip is
   * `itemId` when given (a drop on that clip), else the selected clip, else the
   * clip under the playhead. `at` is a timeline time (defaults to the playhead).
   */
  const addItem = (payload, track, at = playhead, itemId = null) => {
    if (!comp || !ctx) return;
    const t = Math.round(Math.max(0, at) * 1000) / 1000;
    if (track === 'video') {
      let item;
      if (payload.kind === 'clip') { const c = ctx.clips.find((x) => x.id === payload.id); if (!c) return; item = { id: newId(), kind: 'clip', clip: c.id, asset: null, in: c.start, out: c.end, layout: 'inherit', regions: [], volume: 1, muted: false, label: c.title }; }
      else if (payload.kind === 'asset') { const a = ctx.assets.find((x) => x.id === payload.id); if (!a || a.kind !== 'video') return; item = { id: newId(), kind: 'asset', asset: a.id, clip: null, in: 0, out: a.duration, layout: 'fit', regions: [], volume: 1, muted: false, label: a.name }; }
      else { const d = ctx.project.source.duration; item = { id: newId(), kind: 'source', clip: null, asset: null, in: 0, out: Math.min(d, DEFAULT_SOURCE_RANGE), layout: 'fill', regions: [], volume: 1, muted: false, label: 'Source' }; }
      item = { ...item, overlays: [], music: [], sfx: [] };
      // insert after the item at that time (or at the end)
      const hit = videoItemAt(comp, t);
      const idx = hit ? hit.index + 1 : comp.video.length;
      change({ ...comp, video: [...comp.video.slice(0, idx), item, ...comp.video.slice(idx)] }, 'Add item');
      setSelected({ kind: 'video', id: item.id });
      return;
    }
    const a = ctx.assets.find((x) => x.id === payload.id);
    if (!a) return;
    if (!assetsFor([a], track).length) { dispatch(toast.error(track === 'overlay' ? 'Only video files can be overlaid' : 'That file has no audio')); return; }
    // which clip gets it, and where inside that clip
    let host = null;
    if (itemId) { const i = comp.video.findIndex((v) => v.id === itemId); if (i >= 0) host = { item: comp.video[i], index: i, position: positions[i] }; }
    if (!host && selected?.kind === 'video') { const i = comp.video.findIndex((v) => v.id === selected.id); if (i >= 0) host = { item: comp.video[i], index: i, position: positions[i] }; }
    if (!host) host = hostItemAt(comp, t);
    if (!host) { dispatch(toast.info('Add a clip to the timeline first, then select it to give it overlays, music or sound effects')); return; }
    const clipDur = itemDuration(host.item);
    const inHost = t >= host.position.start && t <= host.position.end;
    const offset = inHost ? Math.round(Math.max(0, Math.min(clipDur, t - host.position.start)) * 1000) / 1000 : 0;
    const x = newAttachment(track, a, offset, clipDur);
    change(setAttachments(comp, host.item.id, track, [...attachmentsOf(host.item, track), x]), `Add ${ATTACHMENT_LABEL[track].toLowerCase()}`);
    setSelected({ kind: 'video', id: host.item.id, sub: { kind: track, id: x.id } });
  };
  /** A drop on the timeline: audio files attach as music to the clip under the cursor; clips and video files go on the video track there. */
  const onDropAsset = (payload, at, itemId) => {
    const a = payload.kind === 'asset' ? ctx.assets.find((x) => x.id === payload.id) : null;
    if (a && a.kind === 'audio') addItem(payload, 'music', at, itemId);
    else addItem(payload, 'video', at);
  };

  const splitAtPlayhead = () => {
    if (!comp) return;
    if (selected?.kind === 'video' && selected.sub) {
      const i = comp.video.findIndex((v) => v.id === selected.id);
      if (i < 0) return;
      const item = comp.video[i], pos = positions[i];
      if (playhead < pos.start || playhead > pos.end) { dispatch(toast.info('Move the playhead inside that clip to split its extra')); return; }
      const list = attachmentsOf(item, selected.sub.kind);
      const next = splitAttachment(list, selected.sub.id, playhead - pos.start);
      if (next === list) dispatch(toast.info('Move the playhead at least 0.3 s inside it to split it'));
      else change(setAttachments(comp, item.id, selected.sub.kind, next), 'Split');
      return;
    }
    const target = selected?.kind === 'video' ? comp.video.find((v) => v.id === selected.id) : active?.item;
    if (!target) return;
    const next = splitVideoItem(comp, target.id, playhead);
    if (next === comp) dispatch(toast.info('Move the playhead at least 0.3 s inside the item to split it'));
    else change(next, 'Split');
  };
  const removeSelected = () => {
    if (!comp || !selected) return;
    if (selected.kind === 'video' && selected.sub) {
      // an open extra of the clip: remove just that, keep the clip selected
      change(removeAttachment(comp, selected.id, selected.sub.kind, selected.sub.id), `Remove ${ATTACHMENT_LABEL[selected.sub.kind].toLowerCase()}`);
      setSelected({ kind: 'video', id: selected.id });
      return;
    }
    if (selected.kind === 'video') { const i = comp.video.findIndex((v) => v.id === selected.id); if (i < 0) return; const prev = comp.video[i - 1]; const video = comp.video.filter((v) => v.id !== selected.id); let transitions = comp.transitions.filter((t) => t.afterItemId !== (prev ? prev.id : '')); transitions = transitions.map((t) => (t.afterItemId === selected.id && prev ? { ...t, afterItemId: prev.id } : t)).filter((t) => t.afterItemId !== selected.id); change({ ...comp, video, transitions }, 'Remove'); }
    else if (selected.kind === 'transition') change({ ...comp, transitions: comp.transitions.filter((t) => t.afterItemId !== selected.id) }, 'Remove transition');
    setSelected(null);
  };
  const setField = (patch) => change({ ...comp, ...patch }, 'Settings');
  /** Puts a reel theme on the whole timeline: its effects and scene, its caption design, and its transition on every join. */
  const pickTheme = (id) => {
    const t = getTheme(id);
    if (!t) { if (!id) setField({ theme: null }); return; }
    const a = applyTheme(t);
    const tr = a.theme.transition;
    const transitions = tr ? comp.video.slice(0, -1).map((v, i) => ({ afterItemId: v.id, type: tr.type, duration: clampTransition(tr.duration, v, comp.video[i + 1]) })).filter((x) => x.duration >= 0.1) : comp.transitions;
    change({ ...comp, theme: a.theme, captionStyle: a.captionStyle, transitions }, 'Theme');
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await compositionsApi.update(compositionId, toPatch(comp));
      setComp((cur) => ({ ...cur, ...r.composition, video: cur.video, transitions: cur.transitions }));
      setData((d) => ({ ...d, composition: r.composition, summary: r.summary }));
      setDirty(false);
      dispatch(toast.success('Timeline saved'));
      return r.composition;
    } catch (e) { dispatch(toast.error(errorMessage(e))); return null; } finally { setSaving(false); }
  };
  const renderPreview = async () => {
    setPreviewBusy(true);
    try {
      if (dirty) { const ok = await save(); if (!ok) return; }
      const r = await compositionsApi.renderPreview(compositionId);
      setComp((cur) => ({ ...cur, preview: r.composition.preview, version: r.composition.version }));
      if (r.cached) { setMode('rendered'); setPlaying(false); } else dispatch(toast.info('Rendering preview…'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setPreviewBusy(false); }
  };
  const doExport = async () => {
    try {
      if (dirty) { const ok = await save(); if (!ok) return; }
      const exp = await compositionsApi.exportComposition(compositionId);
      setExports((l) => [exp, ...l]);
      dispatch(toast.success('Export queued'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const remove = async () => {
    if (!window.confirm('Delete this timeline? Exports already made are kept.')) return;
    try { await compositionsApi.remove(compositionId); navigate(`/app/projects/${comp.project}`); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  useImperativeHandle(ref, () => ({ save: () => (dirty ? save() : Promise.resolve(comp)), isDirty: () => dirty, isExtended: () => extended }), [dirty, extended, comp]); // eslint-disable-line react-hooks/exhaustive-deps

  // switch to the rendered preview automatically when it becomes ready for the current version
  const previewReady = comp?.preview?.status === 'ready' && comp.preview.version === comp.version && !dirty;
  useEffect(() => { if (previewReady && previewBusy === false && comp.preview.renderedAt && Date.now() - new Date(comp.preview.renderedAt).getTime() < 15000) { setMode('rendered'); setPlaying(false); } }, [previewReady]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!previewReady && mode === 'rendered') { setMode('scrub'); setPlaying(false); } }, [previewReady, mode]);

  if (error) return <div className="page"><ErrorState message={error} onRetry={load} /></div>;
  if (!data || !comp || !ctx) return <LoadingState label="Loading timeline…" />;

  const project = ctx.project;
  const previewScale = layout ? Math.min(1, 420 / layout.height, 560 / layout.width) : 1;
  const mergedExports = exports.map((e) => ({ ...e, ...(liveExports[e.id] || {}) }));
  const previewStatus = comp.preview?.status || 'none';

  const toolbar = (
    <>
      <button className="btn btn-ghost btn-sm" onClick={undo} disabled={!history.length} title="Undo (Ctrl+Z)"><Undo2 size={14} /></button>
      <button className="btn btn-ghost btn-sm" onClick={redo} disabled={!future.length} title="Redo (Ctrl+Shift+Z)"><Redo2 size={14} /></button>
      <button className="btn btn-outline btn-sm" onClick={save} disabled={saving || !dirty}>{saving ? <Spinner /> : <Save size={14} />} Save{embedded ? ' timeline' : ''}</button>
      <button className="btn btn-primary btn-sm" onClick={renderPreview} disabled={previewBusy || ['queued', 'rendering'].includes(previewStatus) || !comp.video.length}>{previewBusy || ['queued', 'rendering'].includes(previewStatus) ? <Spinner /> : <Clapperboard size={14} />} Render preview</button>
      {!embedded && <button className="btn btn-secondary btn-sm" onClick={doExport} disabled={!comp.video.length}><Download size={14} /> Export</button>}
      {!embedded && <button className="btn btn-ghost btn-sm text-error" onClick={remove} aria-label="Delete timeline"><Trash2 size={14} /></button>}
    </>
  );

  return (
    <div className={embedded ? '' : 'page'}>
      {embedded && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="mr-auto text-xs text-base-content/60">
            {comp.video.length} item{comp.video.length === 1 ? '' : 's'} · {comp.transitions.length} transition{comp.transitions.length === 1 ? '' : 's'} · {formatDuration(duration, { ms: true })}{dirty ? ' · unsaved timeline changes' : ''}
            {extended ? ' · the clip Export button renders this timeline' : ' · nothing added yet: the clip exports as usual'}
          </div>
          {toolbar}
        </div>
      )}
      {!embedded && <PageHeader
        crumbs={[{ label: 'Dashboard', to: '/app' }, { label: project.title, to: `/app/projects/${project.id}` }, { label: 'Timeline' }]}
        title={<input className="input input-ghost input-sm w-full max-w-md px-1 text-2xl font-semibold" value={comp.title} onChange={(e) => setField({ title: e.target.value })} aria-label="Timeline title" />}
        subtitle={`${comp.video.length} video item${comp.video.length === 1 ? '' : 's'} · ${comp.transitions.length} transition${comp.transitions.length === 1 ? '' : 's'} · ${formatDuration(duration, { ms: true })}${dirty ? ' · unsaved changes' : ''}`}
        actions={toolbar}
      />}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[260px_minmax(0,1fr)_340px]">
        <AssetPanel project={project} clips={ctx.clips} assets={ctx.assets} onAssetsChanged={(next) => setData((d) => ({ ...d, assets: typeof next === 'function' ? next(d.assets) : next }))} onAdd={(payload, track) => addItem(payload, track)} />

        <div className="card-surface flex flex-col items-center p-4">
          <div className="mb-2 flex w-full items-center justify-between text-xs">
            <div className="join">
              <button className={`btn btn-xs join-item ${mode === 'scrub' ? 'btn-active' : ''}`} onClick={() => { setMode('scrub'); setPlaying(false); }}>Live scrub</button>
              <button className={`btn btn-xs join-item ${mode === 'rendered' ? 'btn-active' : ''}`} onClick={() => { if (previewReady) { setMode('rendered'); setPlaying(false); } }} disabled={!previewReady} title={previewReady ? 'Play the rendered preview (transitions, music, overlays)' : 'Render a preview first'}>Rendered preview</button>
            </div>
            <span className="text-base-content/60">
              {previewStatus === 'rendering' || previewStatus === 'queued' ? 'Rendering preview…' : previewStatus === 'failed' ? `Preview failed: ${comp.preview.error}` : previewStatus === 'stale' || (previewStatus === 'ready' && dirty) ? 'Preview is out of date' : previewStatus === 'ready' ? `Preview rendered ${timeAgo(comp.preview.renderedAt)}` : 'No preview yet'}
            </span>
          </div>
          <div className="relative overflow-hidden rounded-lg bg-black" style={{ width: layout ? layout.width * previewScale : 300, height: layout ? layout.height * previewScale : 400, maxWidth: '100%' }}>
            {mode === 'scrub' ? (
              <>
                <video ref={videoRef} src={videoSrc || undefined} preload="auto" playsInline muted={Boolean(active?.item.muted)} onLoadedMetadata={() => { const v = videoRef.current; if (v && active) v.currentTime = active.mediaTime; }} style={{ position: 'absolute', width: 2, height: 2, opacity: 0, pointerEvents: 'none' }} />
                {layout && <LayoutCanvas videoRef={videoRef} layout={layout} displayWidth={layout.width * previewScale} displayHeight={layout.height * previewScale} />}
                {!comp.video.length && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-base-content/60">Add clips from the left panel to start.</div>}
                {active && <div className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-[11px] text-white">Item {active.index + 1}: {active.item.label || active.item.kind}{active.item.kind === 'clip' && (!active.item.layout || active.item.layout === 'inherit') ? ' · clip framing' : ''}</div>}
                {active && (active.item.overlays || []).filter((o) => { const rel = playhead - active.position.start; return rel >= (o.at || 0) && rel < (o.at || 0) + itemDuration(o); }).map((o) => <OverlayVideo key={o.id} image={ctx.assets.find((x) => x.id === o.asset)?.kind === 'image'} overlay={o} rel={playhead - active.position.start} clipDur={active.position.duration} playing={playing} selected={selected?.sub?.id === o.id} />)}
              </>
            ) : (
              <video ref={renderedRef} src={compositionsApi.previewUrl(compositionId, comp.preview.version)} controls={false} playsInline className="h-full w-full" onTimeUpdate={(e) => setPlayhead(e.target.currentTime)} onEnded={() => setPlaying(false)} onLoadedMetadata={(e) => { e.target.currentTime = Math.min(playhead, e.target.duration || playhead); }} />
            )}
          </div>
          <div className="mt-3 flex w-full items-center gap-2">
            <button className="btn btn-sm btn-circle" onClick={() => seekTo(0)} aria-label="Back to start"><SkipBack size={16} /></button>
            <button className="btn btn-primary btn-sm btn-circle" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} disabled={!comp.video.length}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
            <input type="range" className="range range-primary range-xs flex-1" min={0} max={Math.max(duration, 0.1)} step="0.02" value={Math.min(playhead, duration)} onChange={(e) => seekTo(Number(e.target.value))} />
            <span className="w-28 text-right font-mono text-xs">{formatDuration(playhead, { ms: true })} / {formatDuration(duration, { ms: true })}</span>
          </div>
          <p className="mt-1 w-full text-[11px] text-base-content/50">Live scrub shows the active clip with its framing and its overlays; transitions, music, sound effects and fades are heard and seen in the rendered preview and the export.</p>
        </div>

        <div className="space-y-4">
          <Inspector comp={comp} ctx={ctx} selected={selected} onChange={change} onSelect={setSelected} playhead={playhead} onSplit={splitAtPlayhead} />
          {embedded ? (
            <div className="card-surface p-4">
              <h2 className="mb-1 font-semibold">Whole video</h2>
              <p className="mb-2 text-xs text-base-content/60">Aspect ratio, resolution, format and caption style come from the clip settings on the right of the clip editor.</p>
              <div className="grid grid-cols-2 gap-2">
                <Field label={`Fade in ${(comp.fadeIn || 0).toFixed(1)}s`}><input type="range" className="range range-xs" min="0" max="3" step="0.1" value={comp.fadeIn || 0} onChange={(e) => setField({ fadeIn: Number(e.target.value) })} /></Field>
                <Field label={`Fade out ${(comp.fadeOut || 0).toFixed(1)}s`}><input type="range" className="range range-xs" min="0" max="3" step="0.1" value={comp.fadeOut || 0} onChange={(e) => setField({ fadeOut: Number(e.target.value) })} /></Field>
              </div>
            </div>
          ) : (
          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Output</h2>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Aspect ratio"><select className="select select-bordered select-xs w-full" value={comp.aspectRatio} onChange={(e) => setField({ aspectRatio: e.target.value })}>{RATIOS.map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
              <Field label="Resolution"><select className="select select-bordered select-xs w-full" value={comp.resolution} onChange={(e) => setField({ resolution: e.target.value })}>{RESOLUTIONS.map((r) => <option key={r} value={r}>{r === '2160p' ? '4K (2160p)' : r}</option>)}</select></Field>
              <Field label="Format"><select className="select select-bordered select-xs w-full" value={comp.format} onChange={(e) => setField({ format: e.target.value })}>{FORMAT_OPTIONS.map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
              <Field label="Captions"><label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="checkbox checkbox-xs" checked={comp.captionsEnabled} onChange={(e) => setField({ captionsEnabled: e.target.checked })} /><span className="label-text text-xs">Burn in (clip items)</span></label></Field>
              <Field label={`Fade in ${(comp.fadeIn || 0).toFixed(1)}s`}><input type="range" className="range range-xs" min="0" max="3" step="0.1" value={comp.fadeIn || 0} onChange={(e) => setField({ fadeIn: Number(e.target.value) })} /></Field>
              <Field label={`Fade out ${(comp.fadeOut || 0).toFixed(1)}s`}><input type="range" className="range range-xs" min="0" max="3" step="0.1" value={comp.fadeOut || 0} onChange={(e) => setField({ fadeOut: Number(e.target.value) })} /></Field>
            </div>
            <div className="mt-2 border-t border-base-300 pt-2" data-testid="timeline-theme">
              <Field label="Reel theme" hint={comp.theme ? `${getTheme(comp.theme.id)?.description || 'Your saved look.'} Its transition is put on every join. The clip editor shows a live preview of a theme; here it is applied in the export.` : 'Sets the colour grade, effects, caption design and the transition of every join in one go.'}>
                <select className="select select-bordered select-xs w-full" value={comp.theme?.id || ''} onChange={(e) => pickTheme(e.target.value)} aria-label="Reel theme">
                  <option value="">No theme</option>
                  {comp.theme && !getTheme(comp.theme.id) && <option value={comp.theme.id}>{comp.theme.name || 'Custom'}</option>}
                  {THEME_CATEGORIES.map((c) => <optgroup key={c.id} label={c.name}>{THEMES.filter((t) => t.category === c.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>)}
                </select>
              </Field>
            </div>
          </div>
          )}
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
          <button className="btn btn-outline btn-xs" onClick={splitAtPlayhead} title="Split the selected (or active) item at the playhead (S)"><Scissors size={12} /> Split at playhead</button>
          <button className="btn btn-ghost btn-xs text-error" onClick={removeSelected} disabled={!selected} title={selected?.sub ? 'Remove the open overlay / music / sound effect (Delete)' : 'Remove the selected clip (Delete)'}><Trash2 size={12} /> Remove{selected?.sub ? ` ${ATTACHMENT_LABEL[selected.sub.kind].toLowerCase()}` : ''}</button>
          <span className="ml-auto text-base-content/50">Click a clip to edit it and its overlays, music and sound effects. Drag clips to reorder, drag their edges to trim, click the round marker on a cut to add a transition. Space plays, S splits, Ctrl+Z undoes.</span>
          <button className="btn btn-ghost btn-xs" onClick={() => setPxPerSec((p) => Math.max(8, p / 1.5))} aria-label="Zoom out"><ZoomOut size={12} /></button>
          <button className="btn btn-ghost btn-xs" onClick={() => setPxPerSec((p) => Math.min(240, p * 1.5))} aria-label="Zoom in"><ZoomIn size={12} /></button>
        </div>
        <Tracks comp={comp} ctx={ctx} selected={selected} onSelect={setSelected} onChange={change} playhead={playhead} onSeek={seekTo} pxPerSec={pxPerSec} onDropAsset={onDropAsset} />
      </div>

      {!embedded && mergedExports.length > 0 && (
        <div className="card-surface mt-4 p-4">
          <h2 className="mb-2 flex items-center gap-2 font-semibold"><Film size={14} /> Exports of this timeline</h2>
          <ul className="space-y-1 text-sm">
            {mergedExports.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2">
                <StatusBadge status={e.status} />
                <span className="text-xs text-base-content/60">{e.settings?.editor?.aspectRatio} · {e.settings?.editor?.resolution} · {timeAgo(e.createdAt)}</span>
                {['queued', 'processing'].includes(e.status) && <progress className="progress progress-primary h-1 w-24" value={e.progress} max="100" />}
                {e.error && <span className="text-xs text-error">{e.error}</span>}
                {e.status === 'completed' && <a className="btn btn-primary btn-xs" href={`/api/v1/exports/${e.id}/download`}><Download size={12} /> Download</a>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-base-content/50">All exports are also on the <Link to="/app/exports" className="link">Exports</Link> page.</p>
        </div>
      )}
    </div>
  );
});

export default TimelineEditor;
