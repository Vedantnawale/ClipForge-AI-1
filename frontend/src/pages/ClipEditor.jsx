import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { ChevronLeft, ChevronRight, Download, Pause, Play, Plus, RefreshCw, Save, ScanFace, SkipBack, Trash2, Undo2, UploadCloud } from 'lucide-react';
import { clipsApi, metaApi, projectsApi, exportsApi, compositionsApi, assetsApi, errorMessage } from '../api/client.js';
import { toast } from '../store/uiSlice.js';
import { useRealtimeEvent } from '../realtime/useRealtime.js';
import { ErrorState, Field, LoadingState, PageHeader, Spinner, StatusBadge } from '../components/ui.jsx';
import LayoutCanvas from '../components/LayoutCanvas.jsx';
import CaptionOverlay from '../components/CaptionOverlay.jsx';
import LayoutPicker from '../components/LayoutPicker.jsx';
import { formatDuration, parseTimestamp, formatBytes } from '../utils/format.js';
import { computeLayoutAt, LAYOUT_INFO, regionsNeeded, completeRegions, segmentAt, regionsAt } from '../utils/layout.js';
import { CAPTION_ANIMATIONS, ANIMATION_INFO } from '../utils/captions.js';
import ClipExtras from '../components/timeline/ClipExtras.jsx';
import OverlayVideo from '../components/timeline/OverlayVideo.jsx';
import { toPatch, itemDuration, attachmentCounts } from '../utils/timeline.js';

/**
 * Functional clip editor. A hidden <video> plays the ORIGINAL source between
 * start/end; a canvas draws the layout in force at the playhead (same crop
 * maths as FFmpeg, following smart framing's per-shot segments and tracks) and
 * an overlay animates the captions word by word. Saving persists settings to
 * the clip; Export renders a real file with FFmpeg using exactly these settings.
 *
 * Overlays, music and sound effects of the clip live on the clip's own
 * timeline (one composition per clip, created on first open, item = the clip).
 * They are edited in the "Overlays, music & sound effects" card and saved with
 * the clip; when any exist, the clip's Export renders that timeline.
 */
function toForm(clip) {
  return {
    title: clip.title, start: clip.start, end: clip.end,
    captions: clip.captions.map((c) => ({ ...c, words: c.words ? c.words.map((w) => ({ ...w })) : undefined })),
    editor: { ...clip.editor, captionStyle: { ...clip.editor.captionStyle } },
    framing: {
      layout: clip.framing?.layout || 'auto',
      regions: (clip.framing?.regions || []).map((r) => ({ ...r })),
      segments: (clip.framing?.segments || []).map((s) => ({ ...s, regions: (s.regions || []).map((r) => ({ ...r })), tracks: (s.tracks || []).map((t) => (t || []).map((k) => ({ ...k }))) })),
      manual: Boolean(clip.framing?.manual),
      note: clip.framing?.note,
      facesFound: clip.framing?.facesFound,
    },
  };
}

const SHOT_COLOURS = { fill: '#2563eb', split: '#7c3aed', three: '#db2777', screenshare: '#0d9488', fit: '#64748b' };

export default function ClipEditor() {
  const { clipId } = useParams();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const liveExports = useSelector((s) => s.projects.exportsLive);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [exports, setExports] = useState([]);
  const [caps, setCaps] = useState(null);
  const videoRef = useRef(null);
  const [current, setCurrent] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [framingTouched, setFramingTouched] = useState(null); // null | 'layout' | 'regions' | 'segments'
  const [touchedShots, setTouchedShots] = useState([]); // indexes of segments edited by hand since the last save
  const [extras, setExtras] = useState(null); // the clip's own timeline (overlays / music / sfx live on its clip item)
  const [extrasDirty, setExtrasDirty] = useState(false);
  const [extrasSub, setExtrasSub] = useState(null);
  const [assets, setAssets] = useState([]);
  const [uploading, setUploading] = useState(null);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const d = await clipsApi.get(clipId);
      setData(d);
      setForm(toForm(d.clip));
      setDirty(false);
      setFramingTouched(null);
      setTouchedShots([]);
      setExports(await clipsApi.exports(clipId));
      // the clip's own timeline carries its overlays / music / sound effects; create it on first open
      const comp = d.composition || (await compositionsApi.create({ projectId: d.project.id, clipId }));
      setExtras(comp);
      setExtrasDirty(false);
      setAssets(await assetsApi.list(d.project.id));
    } catch (e) { setError(errorMessage(e)); }
  }, [clipId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { metaApi.capabilities().then(setCaps).catch(() => {}); }, []);
  useRealtimeEvent('export:update', (e) => { if (e.clip === clipId) setExports((list) => (list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [e, ...list])); });
  // Smart framing runs in the preview job after a layout change: pick up the new shots when they arrive (unless the user is mid-edit).
  useRealtimeEvent('clip:update', (c) => {
    if (c.id !== clipId || dirty) return;
    setData((d) => (d ? { ...d, clip: { ...d.clip, ...c } } : d));
    setForm((f) => (f ? { ...f, framing: toForm(c).framing } : f));
  });

  const project = data?.project;
  const source = project?.source;
  const update = (patch) => { setForm((f) => ({ ...f, ...patch })); setDirty(true); };
  const changeExtras = (next) => { setExtras(next); setExtrasDirty(true); };
  const uploadFiles = async (files) => {
    for (const file of files) {
      setUploading({ name: file.name, progress: 0 });
      try {
        const asset = await assetsApi.upload(project.id, file, (p) => setUploading({ name: file.name, progress: p }));
        setAssets((list) => [asset, ...list]);
        dispatch(toast.success(`${asset.kind === 'audio' ? 'Audio' : 'Video'} added: ${asset.name}`));
      } catch (e) { dispatch(toast.error(errorMessage(e))); }
    }
    setUploading(null);
  };
  const updateEditor = (patch) => update({ editor: { ...form.editor, ...patch } });
  const updateStyle = (patch) => updateEditor({ captionStyle: { ...form.editor.captionStyle, ...patch } });
  const setLayout = (layout) => {
    if (layout === form.framing.layout) return;
    update({ framing: { layout, regions: [], segments: form.framing.segments.filter((x) => x.manual), manual: false, note: layout === 'auto' ? 'Shots and people will be detected again on save' : `Shots will be framed as ${LAYOUT_INFO[layout]?.label} on save` } });
    setFramingTouched('layout');
    setTouchedShots([]);
  };
  const updateRegion = (i, patch) => {
    const regions = completeRegions(form.framing.layout, form.framing.regions).map((r, k) => (k === i ? { ...r, ...patch } : r));
    update({ framing: { ...form.framing, regions, segments: [], manual: true, note: 'Positioned manually' } });
    setFramingTouched('regions');
  };
  /** Per-shot overrides (smart framing): change one segment's layout or drag its regions; the shot becomes manual and keeps its position. */
  const updateShot = (index, patch) => {
    const segments = form.framing.segments.map((seg, k) => {
      if (k !== index) return seg;
      const layout = patch.layout || seg.layout;
      let regions = patch.regions || regionsAt(seg, current); // a layout change starts from where the people were
      regions = layout === 'fit' ? [] : layout === 'fill' ? regions.slice(0, 1) : completeRegions(layout, regions);
      return { ...seg, layout, regions, tracks: [], manual: patch.manual ?? true, note: patch.manual === false ? 'Will be framed automatically again' : 'Set manually' };
    });
    update({ framing: { ...form.framing, segments } });
    setFramingTouched((t) => (t === 'layout' ? t : 'segments'));
    setTouchedShots((list) => (list.includes(index) ? list : [...list, index]));
  };

  // Playback window control
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !form) return undefined;
    const onTime = () => {
      setCurrent(v.currentTime);
      if (v.currentTime >= form.end) { v.pause(); setPlaying(false); }
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [form]);
  // Smooth caption timing while playing (timeupdate fires only ~4x/s)
  useEffect(() => {
    if (!playing) return undefined;
    let raf;
    const tick = () => { const v = videoRef.current; if (v) setCurrent(v.currentTime); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const seekTo = (t) => { const v = videoRef.current; if (v) { v.currentTime = t; setCurrent(t); } };
  const togglePlay = () => {
    const v = videoRef.current; if (!v) return;
    if (playing) { v.pause(); setPlaying(false); return; }
    if (v.currentTime < form.start || v.currentTime >= form.end) v.currentTime = form.start;
    v.play().then(() => setPlaying(true)).catch(() => {});
  };

  // Layout maths that mirrors the backend (same crops FFmpeg will use), evaluated at the playhead so per-shot layouts and tracks show live.
  const layout = useMemo(() => {
    if (!source || !form) return null;
    return computeLayoutAt(source, form.framing, current, { aspectRatio: form.editor.aspectRatio, focusX: form.editor.focusX, focusY: form.editor.focusY, resolution: form.editor.resolution });
  }, [source, form, current]);
  const shots = form?.framing.segments || [];
  const shotIndex = shots.length ? shots.indexOf(segmentAt(shots, current)) : -1;
  const shot = shotIndex >= 0 ? shots[shotIndex] : null;

  const relCaptions = useMemo(() => {
    if (!form) return [];
    return form.captions
      .filter((c) => c.end > form.start && c.start < form.end)
      .map((c) => ({ start: Math.max(0, c.start - form.start), end: Math.min(form.end, c.end) - form.start, text: c.text, words: c.words?.map((w) => ({ start: w.start - form.start, end: w.end - form.start, text: w.text })).filter((w) => w.end > 0) }));
  }, [form]);
  const activeCaption = useMemo(() => form?.captions.find((c) => current >= c.start && current < c.end), [form, current]);

  const save = async ({ rerender = false } = {}) => {
    setSaving(true);
    try {
      const body = { title: form.title, start: form.start, end: form.end, captions: form.captions, editor: form.editor, rerenderPreview: rerender };
      if (framingTouched === 'regions') body.framing = { layout: form.framing.layout === 'auto' ? 'fill' : form.framing.layout, regions: completeRegions(form.framing.layout === 'auto' ? 'fill' : form.framing.layout, form.framing.regions), manual: true };
      else if (framingTouched === 'layout') body.framing = { layout: form.framing.layout };
      else if (framingTouched === 'segments') body.framing = { layout: form.framing.layout, segments: touchedShots.map((i) => form.framing.segments[i]).filter(Boolean).map((x) => ({ start: x.start, end: x.end, layout: x.layout, regions: x.regions, manual: x.manual })) };
      const r = await clipsApi.updateFull(clipId, body);
      const clip = r.clip;
      setData((d) => ({ ...d, clip }));
      setForm(toForm(clip));
      setDirty(false);
      setFramingTouched(null);
      setTouchedShots([]);
      if (extras && (extrasDirty || r.composition)) {
        // the clip PATCH keeps the timeline's range / settings in step; put our overlays, music and sfx on that fresh copy and save it
        const synced = r.composition || extras;
        const merged = { ...synced, video: synced.video.map((v) => { const mine = extras.video.find((x) => x.id === v.id); return mine ? { ...v, overlays: mine.overlays || [], music: mine.music || [], sfx: mine.sfx || [] } : v; }) };
        if (extrasDirty) { const saved = await compositionsApi.update(merged.id, toPatch(merged)); setExtras(saved.composition); } else setExtras(merged);
        setExtrasDirty(false);
      }
      dispatch(toast.success(rerender || framingTouched ? 'Saved; preview re-render queued' : 'Clip saved'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setSaving(false); }
  };
  const detect = async () => {
    setDetecting(true);
    try {
      if (dirty) await save();
      const clip = await clipsApi.detectFaces(clipId);
      setData((d) => ({ ...d, clip }));
      setForm(toForm(clip));
      setFramingTouched(null);
      setTouchedShots([]);
      dispatch(toast.info(clip.framing?.note || 'Detection finished'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setDetecting(false); }
  };
  const doExport = async () => {
    try {
      if (dirty || extrasDirty) await save();
      const exp = await clipsApi.exportClip(clipId, {});
      setExports((l) => [exp, ...l]);
      dispatch(toast.success('Export queued'));
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const remove = async () => {
    if (!window.confirm('Delete this clip?')) return;
    try { await clipsApi.remove(clipId); navigate(`/app/projects/${project.id}`); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };

  if (error) return <div className="page"><ErrorState message={error} onRetry={load} /></div>;
  if (!data || !form || !source || !layout) return <LoadingState label="Loading clip…" />;

  const duration = form.end - form.start;
  const previewScale = Math.min(1, 460 / layout.height, 640 / layout.width);
  const styleBase = form.editor.captionStyle;
  const mergedExports = exports.map((e) => ({ ...e, ...(liveExports[e.id] || {}) }));
  const fixedLayout = form.framing.layout === 'auto' ? 'fill' : form.framing.layout;
  const regions = completeRegions(fixedLayout, form.framing.regions);
  const showRegions = !shots.length && (fixedLayout !== 'fill' || form.framing.regions.length > 0) && fixedLayout !== 'fit';
  const shotRegions = shot ? (shot.layout === 'fit' ? [] : shot.layout === 'fill' ? regionsAt(shot, current).slice(0, 1) : completeRegions(shot.layout, regionsAt(shot, current))) : [];
  const regionLabel = (l, i) => (l === 'screenshare' ? 'Webcam' : regionsNeeded(l) > 1 ? `Person ${i + 1}` : 'Speaker');
  const animations = caps?.captionAnimations?.map((a) => a.id) || CAPTION_ANIMATIONS;
  const currentAnimation = styleBase.animation || 'karaoke';
  const extrasItem = extras ? (extras.video.find((v) => v.kind === 'clip' && v.clip === clipId) || extras.video[0]) : null;
  const extrasCounts = extras ? attachmentCounts(extras) : { overlays: 0, audio: 0 };
  const relNow = Math.max(0, current - form.start);
  const liveOverlays = extrasItem ? (extrasItem.overlays || []).filter((o) => relNow >= (o.at || 0) && relNow < (o.at || 0) + itemDuration(o)) : [];

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ label: 'Dashboard', to: '/app' }, { label: project.title, to: `/app/projects/${project.id}` }, { label: 'Clip editor' }]}
        title={<input className="input input-ghost input-lg w-full max-w-xl px-0 text-2xl font-bold" value={form.title} onChange={(e) => update({ title: e.target.value })} aria-label="Clip title" />}
        subtitle={`${formatDuration(form.start, { ms: true })} → ${formatDuration(form.end, { ms: true })} · ${duration.toFixed(1)}s · ${data.clip.reason}`}
        actions={
          <>
            <button className="btn btn-outline btn-sm" onClick={() => save({ rerender: true })} disabled={saving}><RefreshCw size={14} /> Save & re-render preview</button>
            <button className="btn btn-primary btn-sm" onClick={() => save()} disabled={saving || !(dirty || extrasDirty)}>{saving ? <Spinner /> : <Save size={14} />} Save</button>
            <button className="btn btn-secondary btn-sm" onClick={doExport}><Download size={14} /> Export</button>
            <button className="btn btn-ghost btn-sm text-error" onClick={remove} aria-label="Delete clip"><Trash2 size={14} /></button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        {/* Preview */}
        <div>
          <div className="card-surface flex flex-col items-center p-4">
            <div className="relative overflow-hidden rounded-lg bg-black" style={{ width: layout.width * previewScale, height: layout.height * previewScale, maxWidth: '100%' }}>
              <video
                ref={videoRef}
                src={projectsApi.sourceUrl(project.id)}
                preload="auto"
                playsInline
                onLoadedMetadata={() => seekTo(form.start)}
                style={{ position: 'absolute', width: 2, height: 2, opacity: 0, pointerEvents: 'none' }}
                muted={!form.editor.audioEnabled}
              />
              <LayoutCanvas videoRef={videoRef} layout={layout} displayWidth={layout.width * previewScale} displayHeight={layout.height * previewScale} />
              {/* overlays sit under the captions, as in the export (captions are burned last) */}
              {liveOverlays.map((o) => <OverlayVideo key={o.id} overlay={o} rel={relNow} playing={playing} selected={extrasSub?.id === o.id} />)}
              {form.editor.captionsEnabled && !liveOverlays.some((o) => o.hideCaptions) && <CaptionOverlay captions={relCaptions} current={Math.max(0, current - form.start)} style={styleBase} layout={layout} scale={previewScale} />}
            </div>
            <div className="mt-3 flex w-full items-center gap-2">
              <button className="btn btn-sm btn-circle" onClick={() => seekTo(form.start)} aria-label="Back to start"><SkipBack size={16} /></button>
              <button className="btn btn-primary btn-sm btn-circle" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <input type="range" className="range range-primary range-xs flex-1" min={form.start} max={form.end} step="0.05" value={Math.min(Math.max(current, form.start), form.end)} onChange={(e) => seekTo(Number(e.target.value))} />
              <span className="w-24 text-right font-mono text-xs">{formatDuration(Math.max(0, current - form.start), { ms: true })} / {duration.toFixed(1)}s</span>
            </div>
            {shots.length > 0 && (
              <div className="mt-2 w-full" data-testid="shot-strip">
                <div className="flex h-5 w-full overflow-hidden rounded" role="listbox" aria-label="Shots">
                  {shots.map((s, i) => (
                    <button
                      key={i}
                      type="button"
                      role="option"
                      aria-selected={i === shotIndex}
                      title={`Shot ${i + 1}: ${LAYOUT_INFO[s.layout]?.label}${s.manual ? ' (manual)' : ''} · ${formatDuration(s.start, { ms: true })} → ${formatDuration(s.end, { ms: true })}${s.note ? ` · ${s.note}` : ''}`}
                      onClick={() => seekTo(s.start + 0.05)}
                      className={`h-full min-w-[3px] border-r border-black/40 text-[10px] font-semibold leading-5 text-white transition ${i === shotIndex ? 'ring-2 ring-inset ring-white' : 'opacity-75 hover:opacity-100'}`}
                      style={{ width: `${((Math.min(s.end, form.end) - Math.max(s.start, form.start)) / duration) * 100}%`, background: SHOT_COLOURS[s.layout] || '#475569' }}
                    >
                      {s.manual ? '✎' : ''}
                    </button>
                  ))}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-base-content/60">
                  {Object.entries(SHOT_COLOURS).filter(([l]) => shots.some((s) => s.layout === l)).map(([l, c]) => <span key={l} className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: c }} /> {LAYOUT_INFO[l]?.label}</span>)}
                  <span>· {shots.length} shots from camera cuts; the layout changes only at a cut</span>
                </div>
              </div>
            )}
            <p className="mt-2 text-xs text-base-content/50">{layout.width}×{layout.height} · {LAYOUT_INFO[layout.layout]?.label} layout{shot ? ` (shot ${shotIndex + 1} of ${shots.length})` : ''} · {ANIMATION_INFO[currentAnimation]?.label} captions. The preview applies the same crop maths and word timing FFmpeg uses for the export.</p>
          </div>

          {/* Captions */}
          <div className="card-surface mt-4 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold">Captions ({form.captions.length}){data.clip.display === 'romanized' && <span className="badge badge-ghost badge-sm ml-2">romanized Hinglish</span>}</h2>
              <button className="btn btn-outline btn-xs" onClick={() => update({ captions: [...form.captions, { start: Math.max(form.start, current), end: Math.min(form.end, Math.max(form.start, current) + 2), text: '' }].sort((a, b) => a.start - b.start) })}><Plus size={12} /> Add</button>
            </div>
            <p className="mb-2 text-xs text-base-content/60">Times are on the source timeline. Edit text freely; edited lines re-time their words proportionally. {data.clip.display === 'romanized' ? 'Hindi is shown as romanized Hinglish (set Caption script to "Original script" on the project to keep Devanagari).' : 'The original language is preserved.'}</p>
            <ul className="scrollbar-thin max-h-72 space-y-1 overflow-auto">
              {form.captions.map((c, i) => (
                <li key={i} className={`flex items-center gap-1 rounded p-1 ${activeCaption === c ? 'bg-primary/10' : ''}`}>
                  <input className="input input-bordered input-xs w-20 font-mono" defaultValue={formatDuration(c.start, { ms: true })} key={`s${i}-${c.start}`} onBlur={(e) => { const t = parseTimestamp(e.target.value); if (!Number.isNaN(t)) update({ captions: form.captions.map((x, k) => (k === i ? { ...x, start: t } : x)) }); }} />
                  <input className="input input-bordered input-xs w-20 font-mono" defaultValue={formatDuration(c.end, { ms: true })} key={`e${i}-${c.end}`} onBlur={(e) => { const t = parseTimestamp(e.target.value); if (!Number.isNaN(t)) update({ captions: form.captions.map((x, k) => (k === i ? { ...x, end: t } : x)) }); }} />
                  <input className="input input-bordered input-xs flex-1" value={c.text} onChange={(e) => update({ captions: form.captions.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) })} />
                  {c.words?.length > 0 && <span className="badge badge-ghost badge-xs" title="Word timings from the transcript">⏱</span>}
                  <button className="btn btn-ghost btn-xs" onClick={() => seekTo(c.start)} aria-label="Seek"><Play size={12} /></button>
                  <button className="btn btn-ghost btn-xs text-error" onClick={() => update({ captions: form.captions.filter((_, k) => k !== i) })} aria-label="Remove caption"><Trash2 size={12} /></button>
                </li>
              ))}
            </ul>
          </div>

          {/* Overlays, music & sound effects (the clip's own timeline) */}
          <div className="card-surface mt-4 p-4" data-testid="clip-extras">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h2 className="font-semibold">Overlays, music &amp; sound effects</h2>
              <button className="btn btn-primary btn-xs" onClick={() => fileRef.current?.click()} disabled={Boolean(uploading)}>{uploading ? <Spinner /> : <UploadCloud size={12} />} Add file</button>
              <input ref={fileRef} type="file" className="hidden" multiple accept=".mp3,.wav,.aac,.m4a,.ogg,.flac,.mp4,.mov,.webm,.mkv,.m4v,audio/*,video/*" onChange={(e) => { uploadFiles([...e.target.files]); e.target.value = ''; }} />
            </div>
            {uploading && <div className="mb-2 text-xs">Uploading {uploading.name}… <progress className="progress progress-primary h-1 w-full" value={uploading.progress * 100} max="100" /></div>}
            <p className="mb-2 text-xs text-base-content/60">Picture-in-picture video, music and sound effects for this clip only. Times count from the start of the clip; they are saved with the clip and burned into its export.{extrasCounts.overlays + extrasCounts.audio > 0 ? ' The Export button renders the clip with these included.' : ''}</p>
            {extras && extrasItem ? (
              <ClipExtras plain comp={extras} ctx={{ project, clips: [data.clip], assets }} item={extrasItem} position={{ start: 0, end: itemDuration(extrasItem), duration: itemDuration(extrasItem) }} playhead={relNow} sub={extrasSub} onSelectSub={setExtrasSub} onChange={changeExtras} />
            ) : <p className="text-sm text-base-content/60">Loading…</p>}
          </div>
        </div>

        {/* Controls */}
        <aside className="space-y-4">
          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Layout</h2>
            <LayoutPicker value={form.framing.layout} onChange={setLayout} compact />
            <p className="mt-2 text-xs text-base-content/60">{LAYOUT_INFO[form.framing.layout]?.description} {form.framing.note && <span className="text-base-content/80">· {form.framing.note}</span>}</p>
            <div className="mt-2 flex items-center gap-2">
              <button className="btn btn-outline btn-xs" onClick={detect} disabled={detecting || !(caps?.faceDetection ?? true)}>{detecting ? <Spinner /> : <ScanFace size={12} />} Detect people again</button>
              {caps && caps.faceDetection === false && <span className="text-xs text-warning">Face detection is not available (AI service offline or OpenCV missing).</span>}
            </div>
            {showRegions && (
              <div className="mt-3 space-y-2">
                {regions.map((r, i) => (
                  <div key={i} className="rounded bg-base-300/40 p-2">
                    <div className="mb-1 text-xs font-medium">{regionLabel(fixedLayout, i)}</div>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Horizontal"><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cx} onChange={(e) => updateRegion(i, { cx: Number(e.target.value) })} /></Field>
                      <Field label="Vertical"><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cy} onChange={(e) => updateRegion(i, { cy: Number(e.target.value) })} /></Field>
                    </div>
                    {fixedLayout !== 'fill' && <Field label="Zoom"><input type="range" min="0.08" max="0.6" step="0.01" className="range range-xs" value={r.h} onChange={(e) => updateRegion(i, { h: Number(e.target.value), w: Number(e.target.value) * 0.56 })} /></Field>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {shot && (
            <div className="card-surface p-4" data-testid="shot-panel">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="font-semibold">This shot <span className="font-normal text-base-content/60">{shotIndex + 1} of {shots.length}</span></h2>
                <div className="join">
                  <button className="btn btn-xs join-item" disabled={shotIndex <= 0} onClick={() => seekTo(shots[shotIndex - 1].start + 0.05)} aria-label="Previous shot"><ChevronLeft size={14} /></button>
                  <button className="btn btn-xs join-item" disabled={shotIndex >= shots.length - 1} onClick={() => seekTo(shots[shotIndex + 1].start + 0.05)} aria-label="Next shot"><ChevronRight size={14} /></button>
                </div>
              </div>
              <p className="mb-2 text-xs text-base-content/60">{formatDuration(shot.start, { ms: true })} → {formatDuration(shot.end, { ms: true })} · {(shot.end - shot.start).toFixed(1)}s · {shot.manual ? 'set by hand' : shot.note || 'automatic'}{shot.tracks?.some((t) => t?.length > 1) ? ' · crop follows the person' : ''}</p>
              <LayoutPicker value={shot.layout} onChange={(l) => l !== shot.layout && updateShot(shotIndex, { layout: l })} compact fixedOnly />
              {shotRegions.length > 0 && (
                <div className="mt-3 space-y-2">
                  {shotRegions.map((r, i) => (
                    <div key={i} className="rounded bg-base-300/40 p-2">
                      <div className="mb-1 text-xs font-medium">{regionLabel(shot.layout, i)}</div>
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Horizontal"><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cx} onChange={(e) => updateShot(shotIndex, { regions: shotRegions.map((x, k) => (k === i ? { ...x, cx: Number(e.target.value) } : x)) })} /></Field>
                        <Field label="Vertical"><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cy} onChange={(e) => updateShot(shotIndex, { regions: shotRegions.map((x, k) => (k === i ? { ...x, cy: Number(e.target.value) } : x)) })} /></Field>
                      </div>
                      {shot.layout !== 'fill' && <Field label="Zoom"><input type="range" min="0.08" max="0.6" step="0.01" className="range range-xs" value={r.h} onChange={(e) => updateShot(shotIndex, { regions: shotRegions.map((x, k) => (k === i ? { ...x, h: Number(e.target.value), w: Number(e.target.value) * 0.56 } : x)) })} /></Field>}
                    </div>
                  ))}
                </div>
              )}
              {shot.manual && <button className="btn btn-outline btn-xs mt-2" onClick={() => updateShot(shotIndex, { manual: false })}><Undo2 size={12} /> Let auto frame this shot again</button>}
              <p className="mt-2 text-[11px] text-base-content/50">Changes here apply to this shot only and are kept when people are detected again. Moving a region fixes the crop for the whole shot.</p>
            </div>
          )}

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Trim</h2>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Start (s)"><input type="number" step="0.1" min="0" max={source.duration} className="input input-bordered input-sm w-full" value={form.start} onChange={(e) => update({ start: Math.max(0, Math.min(Number(e.target.value), form.end - 1)) })} /></Field>
              <Field label="End (s)"><input type="number" step="0.1" min="0" max={source.duration} className="input input-bordered input-sm w-full" value={form.end} onChange={(e) => update({ end: Math.min(source.duration, Math.max(Number(e.target.value), form.start + 1)) })} /></Field>
            </div>
            <div className="flex gap-2">
              <button className="btn btn-outline btn-xs" onClick={() => update({ start: Math.min(current, form.end - 1) })}>Set start = playhead</button>
              <button className="btn btn-outline btn-xs" onClick={() => update({ end: Math.max(current, form.start + 1) })}>Set end = playhead</button>
            </div>
            <p className="mt-1 text-xs text-base-content/60">Source length {formatDuration(source.duration)}. Changing the range re-renders the preview on save.</p>
          </div>

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Framing</h2>
            <Field label="Aspect ratio">
              <div className="join">{['9:16', '16:9', '1:1', '4:5', 'source'].map((r) => <button key={r} className={`btn btn-xs join-item ${form.editor.aspectRatio === r ? 'btn-primary' : 'btn-outline'}`} onClick={() => updateEditor({ aspectRatio: r })}>{r}</button>)}</div>
            </Field>
            {!shots.length && fixedLayout === 'fill' && form.framing.regions.length === 0 && (
              <>
                {layout.bands[0].crop.w < source.width - 1 && <Field label="Horizontal position"><input type="range" min="0" max="1" step="0.01" className="range range-xs" value={form.editor.focusX} onChange={(e) => updateEditor({ focusX: Number(e.target.value) })} /></Field>}
                {layout.bands[0].crop.h < source.height - 1 && <Field label="Vertical position"><input type="range" min="0" max="1" step="0.01" className="range range-xs" value={form.editor.focusY} onChange={(e) => updateEditor({ focusY: Number(e.target.value) })} /></Field>}
              </>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Field label="Resolution"><select className="select select-bordered select-sm w-full" value={form.editor.resolution} onChange={(e) => updateEditor({ resolution: e.target.value })}>{['source', '480p', '720p', '1080p'].map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
              <Field label="Format"><select className="select select-bordered select-sm w-full" value={form.editor.format} onChange={(e) => updateEditor({ format: e.target.value })}>{(caps?.formats || ['mp4']).map((f) => <option key={f} value={f}>{f}</option>)}</select></Field>
            </div>
          </div>

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Captions</h2>
            <label className="label cursor-pointer justify-start gap-2"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={form.editor.captionsEnabled} onChange={(e) => updateEditor({ captionsEnabled: e.target.checked })} /><span className="label-text">Burn captions into export</span></label>
            <Field label="Animation">
              <div className="grid grid-cols-3 gap-1">
                {animations.map((a) => (
                  <button key={a} type="button" className={`btn btn-xs ${currentAnimation === a ? 'btn-primary' : 'btn-outline'}`} title={ANIMATION_INFO[a]?.description} onClick={() => updateStyle({ animation: a })}>{ANIMATION_INFO[a]?.label || a}</button>
                ))}
              </div>
            </Field>
            <p className="mb-2 text-xs text-base-content/60">{ANIMATION_INFO[currentAnimation]?.description} Words are timed to the audio using the transcript&apos;s word timestamps.</p>
            <div className="grid grid-cols-2 gap-2">
              <Field label={`Font size ${styleBase.fontSize}`}><input type="range" min="12" max="120" className="range range-xs" value={styleBase.fontSize} onChange={(e) => updateStyle({ fontSize: Number(e.target.value) })} /></Field>
              <Field label="Position"><select className="select select-bordered select-sm w-full" value={styleBase.position} onChange={(e) => updateStyle({ position: e.target.value })}><option value="bottom">Bottom</option><option value="center">Center</option><option value="top">Top</option></select></Field>
              <Field label="Text colour"><input type="color" className="h-8 w-full cursor-pointer rounded" value={styleBase.fontColor} onChange={(e) => updateStyle({ fontColor: e.target.value.toUpperCase() })} /></Field>
              <Field label="Highlight colour"><input type="color" className="h-8 w-full cursor-pointer rounded" value={styleBase.highlightColor || '#FFD400'} onChange={(e) => updateStyle({ highlightColor: e.target.value.toUpperCase() })} disabled={currentAnimation === 'none' || currentAnimation === 'reveal'} /></Field>
              <Field label="Words per line"><select className="select select-bordered select-sm w-full" value={styleBase.maxWordsPerLine || 4} onChange={(e) => updateStyle({ maxWordsPerLine: Number(e.target.value) })} disabled={currentAnimation === 'none'}>{[1, 2, 3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
              <div className="flex flex-col justify-end gap-1 text-sm">
                <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-xs" checked={styleBase.background} onChange={(e) => updateStyle({ background: e.target.checked })} /> Background box</label>
                <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-xs" checked={styleBase.outline} onChange={(e) => updateStyle({ outline: e.target.checked })} /> Outline</label>
                <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-xs" checked={styleBase.bold} onChange={(e) => updateStyle({ bold: e.target.checked })} /> Bold</label>
                <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-xs" checked={typeof styleBase.uppercase === 'boolean' ? styleBase.uppercase : currentAnimation === 'comic'} onChange={(e) => updateStyle({ uppercase: e.target.checked })} /> UPPERCASE</label>
              </div>
            </div>
          </div>

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Audio</h2>
            <label className="label cursor-pointer justify-start gap-2"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={form.editor.audioEnabled} onChange={(e) => updateEditor({ audioEnabled: e.target.checked })} /><span className="label-text">Keep original audio</span></label>
            <Field label={`Volume ${Math.round(form.editor.volume * 100)}%`}><input type="range" min="0" max="2" step="0.05" className="range range-xs" value={form.editor.volume} disabled={!form.editor.audioEnabled} onChange={(e) => updateEditor({ volume: Number(e.target.value) })} /></Field>
          </div>

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Exports of this clip</h2>
            {mergedExports.length === 0 ? <p className="text-sm text-base-content/60">None yet.</p> : (
              <ul className="space-y-2 text-sm">
                {mergedExports.map((e) => (
                  <li key={e.id} className="rounded bg-base-300/50 p-2">
                    <div className="flex items-center justify-between gap-2"><span>{e.settings?.timeline ? 'With overlays / music / sound effects' : `${LAYOUT_INFO[e.settings?.framing?.layout]?.label || 'Auto'}${e.settings?.framing?.segments?.length > 1 ? ` (${e.settings.framing.segments.length} shots)` : ''}`} · {e.settings?.editor?.aspectRatio} · {e.settings?.editor?.resolution} · {e.settings?.editor?.format}</span><StatusBadge status={e.status} /></div>
                    {['queued', 'processing'].includes(e.status) && <progress className="progress progress-primary mt-1 h-1 w-full" value={e.progress} max="100" />}
                    {e.error && <div className="text-xs text-error">{e.error}</div>}
                    {e.status === 'completed' && <a className="btn btn-primary btn-xs mt-1" href={exportsApi.downloadUrl(e.id)}><Download size={12} /> Download {formatBytes(e.sizeBytes)}</a>}
                    {['failed', 'cancelled'].includes(e.status) && <button className="btn btn-outline btn-xs mt-1" onClick={() => exportsApi.retry(e.id).then((n) => setExports((l) => [n, ...l])).catch((err) => dispatch(toast.error(errorMessage(err))))}>Retry</button>}
                  </li>
                ))}
              </ul>
            )}
            <Link to="/app/exports" className="link mt-2 block text-xs">All exports →</Link>
          </div>
        </aside>
      </div>

    </div>
  );
}
