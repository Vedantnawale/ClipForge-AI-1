import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { AudioLines, Captions as CaptionsIcon, ChevronLeft, Clapperboard, ChevronRight, Copy, CopyCheck, Download, Frame, Gauge, ImageDown, LayoutTemplate, Move, MoveHorizontal, MoveVertical, Pause, Play, Plus, Redo2, RefreshCw, Replace, Save, ScanFace, Search, SkipBack, Sparkles, Trash2, Undo2, UploadCloud, ZoomIn } from 'lucide-react';
import { clipsApi, metaApi, projectsApi, exportsApi, compositionsApi, assetsApi, themesApi, errorMessage } from '../api/client.js';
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
import ClipTimeline from '../components/timeline/ClipTimeline.jsx';
import AttachmentAudio from '../components/timeline/AttachmentAudio.jsx';
import { newId, toPatch, itemDuration, attachmentCounts, updateAttachment, keepRanges, keptDuration, cutTime, cutAt, mergeCuts, zoomAt, speechGaps, ZOOM_ORIGIN } from '../utils/timeline.js';
import TitleLayer from '../components/editor/TitleLayer.jsx';
import ClipTitles from '../components/editor/ClipTitles.jsx';
import { loadTemplates, saveTemplates, makeTemplate, applyTemplate, templateSummary } from '../utils/clipTemplates.js';
import PreviewDrag from '../components/editor/PreviewDrag.jsx';
import { AnimationPicker, AspectPicker, ExportPresets, IconLabel, PositionPicker, PresetPicker, StyleToggles } from '../components/editor/Pickers.jsx';
import { loadCustomPresets, saveCustomPresets, pickStyle, replaceStyle } from '../utils/captionPresets.js';
import { ThemePicture, ThemeFinish, useThemeLook } from '../components/theme/ThemeStage.jsx';
import { ThemeLibrary, EffectsPanel } from '../components/theme/ThemePanel.jsx';
import CaptionDesign from '../components/theme/CaptionDesign.jsx';
import { applyTheme, themeTitles } from '../../../shared/themes/index.js';
import { faceZonesFor } from '../../../shared/captions/plan.js';
import { safeArea } from '../../../shared/captions/style.js';
import { countMatches, replaceInCaptions } from '../utils/findReplace.js';
import SpellCheck from '../components/editor/SpellCheck.jsx';
import { trackFeature } from '../utils/track.js';
import { applyFixes } from '../utils/wordFixes.js';

/**
 * Functional clip editor. A hidden <video> plays the ORIGINAL source between
 * start/end; a canvas draws the layout in force at the playhead (same crop
 * maths as FFmpeg, following smart framing's per-shot segments and tracks) and
 * an overlay animates the captions word by word. Saving persists settings to
 * the clip; Export renders a real file with FFmpeg using exactly these settings.
 *
 * Overlays, music and sound effects of the clip live on the clip's own
 * timeline (one composition per clip, created on first open, item = the clip).
 * They are edited in the "Overlays, music & sound effects" card and on the
 * "Timeline" card under it (drag to move / trim, split), and saved with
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

const r3 = (n) => Math.round(n * 1000) / 1000;
const TABS = [{ id: 'frame', label: 'Frame', Icon: Frame }, { id: 'theme', label: 'Theme', Icon: Clapperboard }, { id: 'captions', label: 'Captions', Icon: CaptionsIcon }, { id: 'export', label: 'Audio & export', Icon: Download }];

/** A labelled group of buttons (not a <label>, so a click on the heading does not press the first button). */
function Group({ label, children }) {
  return <div className="mt-3"><div className="pb-1 text-sm font-medium">{label}</div>{children}</div>;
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
  const [history, setHistory] = useState({ past: [], future: [] }); // undo / redo of every edit on this page (cleared on load and save)
  const lastEdit = useRef({ label: '', t: 0 });
  const live = useRef(null);
  live.current = { form, extras, framingTouched, touchedShots }; // what an undo step would go back to
  const [tab, setTab] = useState('frame');
  const [customPresets, setCustomPresets] = useState(loadCustomPresets);
  const [fr, setFr] = useState({ find: '', replace: '' });
  const [batch, setBatch] = useState(false); // a change is being written to the project's other clips
  const [videoBusy, setVideoBusy] = useState(true); // the source video is still loading / buffering / seeking
  const [videoError, setVideoError] = useState(false);
  const busyTimer = useRef(null);
  /** Shows the loading note only when the wait is long enough to notice (a quick seek never flashes it). */
  const markBusy = (busy) => { clearTimeout(busyTimer.current); if (busy) busyTimer.current = setTimeout(() => setVideoBusy(true), 300); else setVideoBusy(false); };
  useEffect(() => () => clearTimeout(busyTimer.current), []);
  const [assets, setAssets] = useState([]);
  const [uploading, setUploading] = useState(null);
  const [proxyOn, setProxyOn] = useState(false); // the light 720p editing copy is playing instead of the original
  const [proxyState, setProxyState] = useState('none');
  const resumeAt = useRef(null); // where to carry on after the video file is swapped
  const [rate, setRate] = useState(1);
  const [finding, setFinding] = useState(false); // looking for pauses
  const [wave, setWave] = useState(null); // the clip's own waveform { peaks, start, end }
  const [waves, setWaves] = useState({}); // waveforms of the music / sound-effect files, by asset id
  const [templates, setTemplates] = useState(loadTemplates);
  const [myThemes, setMyThemes] = useState([]); // the user's saved themes (kept on the server, for every clip)
  const [still, setStill] = useState(null); // a frame of this clip, shown on the theme cards
  const [showSafe, setShowSafe] = useState(false);
  const pictureRef = useRef(null);
  const fileRef = useRef(null);
  const [previewRoom, setPreviewRoom] = useState(0); // width available for the preview inside its card, in px
  const previewWatch = useRef(null);
  const previewBox = useCallback((el) => {
    previewWatch.current?.disconnect();
    previewWatch.current = null;
    if (!el) return;
    const measure = () => { const cs = getComputedStyle(el); setPreviewRoom(Math.max(120, Math.floor(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)))); };
    previewWatch.current = new ResizeObserver(measure);
    previewWatch.current.observe(el);
    measure();
  }, []);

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
      setHistory({ past: [], future: [] });
      setAssets(await assetsApi.list(d.project.id));
      // a heavy source (1080p / 60 fps) is slow to seek: ask for the light editing copy, and play it when it exists
      setProxyOn(Boolean(d.project.source?.proxyReady));
      setProxyState(d.project.source?.proxyStatus || 'none');
      if (!d.project.source?.proxyReady) projectsApi.ensureProxy(d.project.id).then(setProxyState).catch(() => {});
    } catch (e) { setError(errorMessage(e)); }
  }, [clipId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { metaApi.capabilities().then(setCaps).catch(() => {}); }, []);
  useEffect(() => { themesApi.list().then(setMyThemes).catch(() => {}); }, []);
  useRealtimeEvent('export:update', (e) => { if (e.clip === clipId) setExports((list) => (list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [e, ...list])); });
  // Smart framing runs in the preview job after a layout change: pick up the new shots when they arrive (unless the user is mid-edit).
  useRealtimeEvent('clip:update', (c) => {
    if (c.id !== clipId || dirty) return;
    setData((d) => (d ? { ...d, clip: { ...d.clip, ...c } } : d));
    setForm((f) => (f ? { ...f, framing: toForm(c).framing } : f));
  });

  // the editing copy is made in the background: switch to it when it is ready, without interrupting playback
  useRealtimeEvent('project:update', (p) => {
    if (!data?.project || p.id !== data.project.id || !p.source) return;
    setProxyState(p.source.proxyStatus || 'none');
    setData((d) => (d ? { ...d, project: { ...d.project, source: { ...d.project.source, proxyStatus: p.source.proxyStatus, proxyReady: p.source.proxyReady } } } : d));
  });
  useEffect(() => {
    if (!data?.project?.source?.proxyReady || proxyOn || playing) return;
    resumeAt.current = videoRef.current?.currentTime ?? null;
    setProxyOn(true);
  }, [data?.project?.source?.proxyReady, proxyOn, playing]);

  const project = data?.project;
  const source = project?.source;
  /** Records one undo step before a change. A run of the same kind of edit (typing, dragging a slider) is one step; '' always starts a new step. */
  const remember = (label) => {
    const now = Date.now();
    const sameRun = label && label === lastEdit.current.label && now - lastEdit.current.t < 700;
    lastEdit.current = { label, t: now };
    if (sameRun) return;
    const snap = live.current;
    setHistory((h) => ({ past: [...h.past.slice(-80), snap], future: [] }));
  };
  const update = (patch, label = Object.keys(patch).join(',')) => { remember(label); setForm((f) => ({ ...f, ...patch })); setDirty(true); };
  const changeExtras = (next, label = '') => { remember(label ? `extras:${label}` : ''); setExtras(next); setExtrasDirty(true); };
  const restore = (snap) => {
    lastEdit.current = { label: '', t: 0 };
    setForm(snap.form); setExtras(snap.extras); setFramingTouched(snap.framingTouched); setTouchedShots(snap.touchedShots);
    setDirty(true); setExtrasDirty(Boolean(snap.extras));
  };
  const undo = () => {
    if (!history.past.length) return;
    setHistory({ past: history.past.slice(0, -1), future: [live.current, ...history.future] });
    restore(history.past[history.past.length - 1]);
  };
  const redo = () => {
    if (!history.future.length) return;
    setHistory({ past: [...history.past, live.current], future: history.future.slice(1) });
    restore(history.future[0]);
  };
  const uploadFiles = async (files) => {
    for (const file of files) {
      setUploading({ name: file.name, progress: 0 });
      try {
        const asset = await assetsApi.upload(project.id, file, (p) => setUploading({ name: file.name, progress: p }));
        setAssets((list) => [asset, ...list]);
        dispatch(toast.success(`${asset.kind === 'audio' ? 'Audio' : asset.kind === 'image' ? 'Image' : 'Video'} added: ${asset.name}`));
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

  /** While playing, the playhead jumps over the cut-out pauses (and stops when the rest of the clip is cut away). */
  const skipCut = useCallback((v) => {
    const f = live.current.form;
    const it = live.current.extras?.video?.find((x) => x.kind === 'clip' && x.clip === clipId) || live.current.extras?.video?.[0];
    if (!f || !it?.cuts?.length || v.paused || v.seeking) return;
    const c = cutAt({ in: f.start, out: f.end, cuts: it.cuts }, v.currentTime);
    if (!c) return;
    if (c.last) { v.pause(); setPlaying(false); } else v.currentTime = c.end;
  }, [clipId]);

  // Playback window control
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !form) return undefined;
    const onTime = () => {
      skipCut(v);
      setCurrent(v.currentTime);
      if (v.currentTime >= form.end) { v.pause(); setPlaying(false); }
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [form, skipCut]);
  // Smooth caption timing while playing (timeupdate fires only ~4x/s)
  useEffect(() => {
    if (!playing) return undefined;
    // The picture itself is drawn every frame by LayoutCanvas; the page (captions, timeline, panels) follows at about 30 updates a second to leave the browser more time for decoding.
    let raf, last = 0;
    const tick = (now) => { const v = videoRef.current; if (v) skipCut(v); if (v && now - last >= 32) { last = now; setCurrent(v.currentTime); } raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, skipCut]);

  // leaving or reloading the tab with unsaved edits asks first
  useEffect(() => {
    if (!(dirty || extrasDirty)) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, extrasDirty]);

  const seekTo = (t) => { const v = videoRef.current; if (v) { v.currentTime = t; setCurrent(t); } };
  const togglePlay = () => {
    const v = videoRef.current; if (!v) return;
    if (playing) { v.pause(); setPlaying(false); return; }
    if (v.currentTime < form.start || v.currentTime >= form.end) v.currentTime = form.start;
    v.play().then(() => setPlaying(true)).catch(() => {});
  };

  /** Arrow keys: move the playhead by a frame (or a second) and stop there. */
  const step = (dt) => {
    const v = videoRef.current; if (!v || !form) return;
    if (!v.paused) { v.pause(); setPlaying(false); }
    seekTo(Math.max(form.start, Math.min(form.end - 0.001, v.currentTime + dt)));
  };
  /** J / K / L: K stops, L plays and then doubles the speed (up to 4x), J slows down again or steps back a second (a browser cannot play backwards). */
  const shuttle = (key) => {
    const v = videoRef.current; if (!v || !form) return;
    const speed = (r) => { v.playbackRate = r; setRate(r); };
    if (key === 'k') { v.pause(); speed(1); setPlaying(false); } else if (key === 'l') { if (v.paused) { speed(1); togglePlay(); } else speed(Math.min(4, v.playbackRate * 2)); } else if (!v.paused && v.playbackRate > 1) speed(v.playbackRate / 2);
    else seekTo(Math.max(form.start, v.currentTime - 1));
  };

  // the clip's own waveform for the timeline (asked again a moment after the range changes)
  const waveStart = form?.start, waveEnd = form?.end;
  useEffect(() => {
    if (waveStart === undefined || !(waveEnd > waveStart)) return undefined;
    let dead = false;
    const timer = setTimeout(() => clipsApi.waveform(clipId, waveStart, waveEnd).then((w) => { if (!dead) setWave(w); }).catch(() => {}), 500);
    return () => { dead = true; clearTimeout(timer); };
  }, [clipId, waveStart, waveEnd]);
  // waveforms of the music / sound-effect files on this clip
  const audioIds = extras ? [...new Set(extras.video.flatMap((v) => [...(v.music || []), ...(v.sfx || [])].map((x) => x.asset)))].sort().join(',') : '';
  useEffect(() => {
    for (const id of audioIds ? audioIds.split(',') : []) {
      if (waves[id]) continue;
      setWaves((w) => ({ ...w, [id]: { peaks: [], duration: 0 } })); // asked once
      assetsApi.waveform(id).then((r) => setWaves((w) => ({ ...w, [id]: r }))).catch(() => {});
    }
  }, [audioIds]); // eslint-disable-line react-hooks/exhaustive-deps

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
      .map((c, index) => ({ ...c, index }))
      .filter((c) => c.end > form.start && c.start < form.end)
      .map((c) => ({ index: c.index, start: Math.max(0, c.start - form.start), end: Math.min(form.end, c.end) - form.start, text: c.text, words: c.words?.map((w) => ({ start: w.start - form.start, end: w.end - form.start, text: w.text })).filter((w) => w.end > 0) }));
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
        const merged = { ...synced, progressBar: extras.progressBar, audioFx: extras.audioFx, look: extras.look, video: synced.video.map((v) => { const mine = extras.video.find((x) => x.id === v.id); return mine ? { ...v, overlays: mine.overlays || [], music: mine.music || [], sfx: mine.sfx || [], texts: mine.texts || [], zooms: mine.zooms || [], cuts: mine.cuts || [] } : v; }) };
        if (extrasDirty) { const saved = await compositionsApi.update(merged.id, toPatch(merged)); setExtras(saved.composition); } else setExtras(merged);
        setExtrasDirty(false);
      }
      setHistory({ past: [], future: [] });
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
      trackFeature('export-clip');
      setExports((l) => [exp, ...l]);
      dispatch(toast.success('Export queued'));
      setTab('export');
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const remove = async () => {
    if (!window.confirm('Delete this clip?')) return;
    try { await clipsApi.remove(clipId); navigate(`/app/projects/${project.id}`); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };

  /** Timeline: an edge of the video bar was dragged by `dt` seconds. */
  const trimBy = (edge, dt) => {
    if (edge === 'start') { const start = r3(Math.max(0, Math.min(form.start + dt, form.end - 1))); update({ start }, ''); if (current < start) seekTo(start); }
    else { const end = r3(Math.min(source.duration, Math.max(form.end + dt, form.start + 1))); update({ end }, ''); if (current > end) seekTo(end); }
  };
  /** Timeline: a caption block was moved (both deltas equal) or one of its edges dragged. Moving keeps the word timings in step. */
  const retimeCaption = (index, dStart, dEnd) => {
    const c = form.captions[index];
    if (!c) return;
    const start = r3(Math.max(0, c.start + dStart)), end = r3(Math.max(start + 0.2, c.end + dEnd));
    const moved = Math.abs(dStart - dEnd) < 0.0005;
    const next = { ...c, start, end };
    if (c.words) next.words = moved ? c.words.map((w) => ({ ...w, start: r3(Math.max(0, w.start + dStart)), end: r3(Math.max(0, w.end + dStart)) })) : c.words.map((w) => ({ ...w }));
    update({ captions: form.captions.map((x, k) => (k === index ? next : x)).sort((a, b) => a.start - b.start) }, '');
  };

  // ---- caption looks ----
  const savePreset = (name) => {
    const st = form.editor.captionStyle;
    const next = [...customPresets, { id: `my-${Date.now().toString(36)}`, name, style: { ...pickStyle(st), uppercase: typeof st.uppercase === 'boolean' ? st.uppercase : st.animation === 'comic' } }];
    setCustomPresets(next); saveCustomPresets(next);
    dispatch(toast.success(`Saved "${name}" to your caption looks (kept in this browser)`));
  };
  const deletePreset = (id) => { const next = customPresets.filter((x) => x.id !== id); setCustomPresets(next); saveCustomPresets(next); };

  // ---- changes written to the project's other clips ----
  const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
  const toOtherClips = async (question, patchFor, done) => {
    if (!window.confirm(question)) return;
    setBatch(true);
    try {
      const others = (await projectsApi.clips(project.id)).filter((c) => c.id !== clipId);
      let changed = 0;
      for (const c of others) { const body = patchFor(c); if (body) { await clipsApi.update(c.id, body); changed += 1; } }
      dispatch(toast.success(done(changed, others.length)));
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setBatch(false); }
  };
  const applyStyleToAll = () => {
    const st = form.editor.captionStyle;
    const style = replaceStyle({ ...pickStyle(st), uppercase: typeof st.uppercase === 'boolean' ? st.uppercase : st.animation === 'comic' });
    return toOtherClips('Use this caption look and reel theme (and captions on / off) on every other clip of this project? Their own look is replaced.', () => ({ editor: { captionsEnabled: form.editor.captionsEnabled, captionStyle: style, theme: form.editor.theme || null } }), (n) => (n ? `Caption look and theme applied to ${plural(n, 'other clip')}${dirty ? '. Save this clip to keep it here too.' : ''}` : 'This project has no other clips'));
  };
  const applyExportToAll = () => toOtherClips(`Use ${form.editor.aspectRatio}, ${form.editor.resolution}, ${form.editor.format} on every other clip of this project?`, () => ({ editor: { aspectRatio: form.editor.aspectRatio, resolution: form.editor.resolution, format: form.editor.format } }), (n) => (n ? `Export settings applied to ${plural(n, 'other clip')}` : 'This project has no other clips'));
  const replaceHere = () => {
    trackFeature('find-replace');
    const r = replaceInCaptions(form.captions, fr.find, fr.replace);
    if (!r.count) return 0;
    update({ captions: r.captions }, '');
    return r.count;
  };
  const replaceEverywhere = () => {
    let total = 0;
    return toOtherClips(`Replace "${fr.find.trim()}" with "${fr.replace.trim()}" in the captions of every clip of this project? The other clips are saved straight away.`, (c) => { const r = replaceInCaptions(c.captions || [], fr.find, fr.replace); total += r.count; return r.count ? { captions: r.captions } : null; }, (n) => {
      const here = replaceHere();
      return `Replaced ${plural(total, 'match', 'matches')} in ${plural(n, 'other clip')}${here ? ` and ${here} in this clip (press Save to keep those)` : ''}`;
    });
  };

  // ---- pauses, templates, copies and covers ----
  const clipItem = () => (extras ? extras.video.find((v) => v.kind === 'clip' && v.clip === clipId) || extras.video[0] : null);
  const setItem = (patch, label = '') => { const it = clipItem(); if (it) changeExtras({ ...extras, video: extras.video.map((v) => (v.id === it.id ? { ...v, ...patch } : v)) }, label); };
  /**
   * Finds the pauses in the clip and cuts them out, keeping a short breath on
   * each side. A pause is a stretch the transcript has no words for (this also
   * works with room noise or music under the voice) or one where the sound is
   * clearly quieter than the rest of the clip.
   */
  const findPauses = async (minPause) => {
    trackFeature('find-pauses');
    const it = clipItem();
    if (!it) return;
    setFinding(true);
    try {
      const silences = await clipsApi.silences(clipId, { start: form.start, end: form.end, minDuration: minPause });
      const PAD = 0.12, WORD_PAD = 0.15; // word timings are a little less exact than the sound level, so they keep a longer breath
      const quiet = silences.map((x) => ({ start: r3(x.start <= form.start + 0.05 ? form.start : x.start + PAD), end: r3(x.end >= form.end - 0.05 ? form.end : x.end - PAD) }));
      const unspoken = speechGaps(form.captions, form.start, form.end, minPause).map((x) => ({ start: r3(x.start + WORD_PAD), end: r3(x.end - WORD_PAD) }));
      const found = mergeCuts([], [...quiet, ...unspoken].filter((c) => c.end - c.start >= 0.15));
      if (!found.length) { dispatch(toast.info(`No pauses longer than ${minPause}s in this clip`)); return; }
      const before = keptDuration({ in: form.start, out: form.end, cuts: it.cuts || [] });
      const cuts = mergeCuts(it.cuts, found);
      const saved = before - keptDuration({ in: form.start, out: form.end, cuts });
      if (saved < 0.05) { dispatch(toast.info('These pauses are already cut')); return; }
      setItem({ cuts });
      dispatch(toast.success(`${plural(found.length, 'pause')} cut: the clip is ${saved.toFixed(1)}s shorter. Press Save to keep it.`));
    } catch (e) { dispatch(toast.error(errorMessage(e))); } finally { setFinding(false); }
  };
  const saveTemplate = () => {
    const it = clipItem();
    const name = window.prompt('Name for this template (the look of this clip: shape, captions, titles, zooms, overlays, music…)');
    if (!it || !name?.trim()) return;
    const next = [...templates, makeTemplate(name, { projectId: project.id, form, comp: extras, item: it })];
    setTemplates(next); saveTemplates(next);
    dispatch(toast.success(`Template "${name.trim()}" saved (kept in this browser)`));
  };
  const deleteTemplate = (id) => { const next = templates.filter((t) => t.id !== id); setTemplates(next); saveTemplates(next); };
  const applyTpl = (tpl) => {
    trackFeature('clip-template');
    const it = clipItem();
    if (!it) return;
    const r = applyTemplate(tpl, { projectId: project.id, clipDur: form.end - form.start, comp: extras, item: it });
    remember(''); // one undo step for the whole template
    const layoutChange = r.layout && r.layout !== form.framing.layout;
    setForm((f) => ({
      ...f,
      editor: { ...f.editor, ...r.editor, captionStyle: { ...f.editor.captionStyle, ...(r.editor.captionStyle || {}) } },
      framing: layoutChange ? { layout: r.layout, regions: [], segments: f.framing.segments.filter((x) => x.manual), manual: false, note: 'The layout from the template is applied on save' } : f.framing,
    }));
    if (layoutChange) { setFramingTouched('layout'); setTouchedShots([]); }
    setDirty(true); setExtras(r.comp); setExtrasDirty(true); setExtrasSub(null);
    dispatch(toast.success(`Template "${tpl.name}" applied${r.skipped ? `. ${plural(r.skipped, 'file-based item')} left out: overlays and sounds only carry over inside the project they were made in` : ''}. Press Save to keep it.`));
  };
  const duplicate = async () => {
    trackFeature('clip-duplicate');
    try {
      if (dirty || extrasDirty) await save();
      const copy = await clipsApi.duplicate(clipId);
      dispatch(toast.success(`Copied as "${copy.title}"`));
      navigate(`/app/clips/${copy.id}`);
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  /** Downloads the frame under the playhead, framed like the export, as a cover image (the saved layout is used, so unsaved changes are saved first). */
  const downloadCover = async () => {
    trackFeature('cover-download');
    try {
      if (dirty || extrasDirty) await save();
      const a = document.createElement('a');
      a.href = clipsApi.coverUrl(clipId, Math.max(form.start, Math.min(form.end - 0.1, current)));
      a.download = '';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };

  // ---- reel theme ----
  const theme = form?.editor.theme || null;
  // the theme's clock is the finished video's (pauses cut out), as in the export
  const themeClip = form ? { in: form.start, out: form.end, cuts: (extras?.video?.find((v) => v.kind === 'clip' && v.clip === clipId) || extras?.video?.[0])?.cuts || [] } : null;
  const themed = useThemeLook(theme, themeClip ? cutTime(themeClip, Math.max(0, current - form.start)) : 0, themeClip ? keptDuration(themeClip) : 1);
  const cardScene = theme?.scene?.type === 'card';
  // faces of the first shot, the same bands the export keeps centred captions off
  const faceZones = useMemo(() => {
    if (!source || !form || cardScene) return [];
    return faceZonesFor(computeLayoutAt(source, form.framing, form.start, { aspectRatio: form.editor.aspectRatio, focusX: form.editor.focusX, focusY: form.editor.focusY, resolution: form.editor.resolution }));
  }, [source, form, cardScene]);
  /** A small picture of the frame on screen, for the theme cards. */
  const snapStill = useCallback(() => {
    try {
      const canvas = pictureRef.current?.querySelector('canvas');
      if (!canvas?.width) return;
      const small = document.createElement('canvas');
      small.width = 270; small.height = Math.round((270 * canvas.height) / canvas.width);
      small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
      setStill(small.toDataURL('image/jpeg', 0.8));
    } catch { /* the cards keep their plain backdrop */ }
  }, []);
  useEffect(() => { if (tab === 'theme' && !still && !videoBusy) snapStill(); }, [tab, still, videoBusy, snapStill]);
  const putTheme = (t) => {
    trackFeature('reel-theme');
    const r = applyTheme(t);
    update({ editor: { ...form.editor, captionStyle: r.captionStyle, theme: r.theme } }, '');
    dispatch(toast.success(`Theme "${t.name}" is on this clip. Your caption text is unchanged. Press Save to keep it.`));
  };
  const setTheme = (next, label = '') => update({ editor: { ...form.editor, theme: next } }, label);
  const saveTheme = async (name) => {
    try {
      const t = theme || {};
      const made = await themesApi.create({ name, caption: pickStyle(form.editor.captionStyle), theme: { effects: t.effects || {}, scene: t.scene || {}, ...(t.transition ? { transition: t.transition } : {}), ...(t.title ? { title: t.title } : {}) } });
      setMyThemes((list) => [made, ...list]);
      dispatch(toast.success(`Saved "${name}" to My themes. It is there for every clip.`));
    } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const deleteTheme = async (t) => {
    if (!window.confirm(`Delete your theme "${t.name}"? Clips that already use it keep their look.`)) return;
    try { await themesApi.remove(t.key); setMyThemes((list) => list.filter((x) => x.key !== t.key)); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const addThemeTitles = () => {
    const it = extras ? extras.video.find((v) => v.kind === 'clip' && v.clip === clipId) || extras.video[0] : null;
    if (!it || !theme) return;
    const titles = themeTitles(theme, { clipTitle: form.title, duration: form.end - form.start, newId });
    if (!titles.length) { dispatch(toast.info('Give the clip a title first: it becomes the opening title.')); return; }
    changeExtras({ ...extras, video: extras.video.map((v) => (v.id === it.id ? { ...v, texts: [...(v.texts || []), ...titles] } : v)) }, '');
    dispatch(toast.success(`${titles.length === 1 ? 'Opening title' : 'Opening and closing titles'} added. Edit or move them under Titles.`));
  };

  if (error) return <div className="page"><ErrorState message={error} onRetry={load} /></div>;
  if (!data || !form || !source || !layout) return <LoadingState label="Loading clip…" />;

  const duration = form.end - form.start;
  // the preview is at most 640 x 460 and never wider than the card it sits in (a phone screen)
  const previewScale = Math.min(1, 460 / layout.height, 640 / layout.width, previewRoom ? previewRoom / layout.width : 1);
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
  const frCount = countMatches(form.captions, fr.find);
  const upperOn = typeof styleBase.uppercase === 'boolean' ? styleBase.uppercase : currentAnimation === 'comic';
  // what can be dragged on the preview: one entry per band of the layout (see PreviewDrag)
  const dragTargets = layout.bands.map((b, i) => {
    if (b.mode !== 'crop') return null;
    if (shot) return shot.layout === 'fit' || (shot.layout === 'screenshare' && i > 0) ? null : { kind: 'region', region: shotRegions[i], zoomable: shot.layout !== 'fill' };
    if (fixedLayout === 'fill' && form.framing.regions.length === 0) return { kind: 'focus' };
    if (fixedLayout === 'screenshare' && i > 0) return null;
    return { kind: 'region', region: regions[i], zoomable: fixedLayout !== 'fill' };
  });
  const dragRegion = (i, patch) => {
    if (!shot) { updateRegion(i, patch); return; }
    const base = shotRegions.length ? shotRegions : [{ cx: 0.5, cy: 0.5, w: 0.2, h: 0.3 }];
    updateShot(shotIndex, { regions: base.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  };
  const liveOverlays = extrasItem ? (extrasItem.overlays || []).filter((o) => relNow >= (o.at || 0) && relNow < (o.at || 0) + itemDuration(o)) : [];
  // cut-out pauses: the clip with its cuts (source seconds), the gaps as clip-relative ranges, the length that is left and where the playhead lands in it
  const cutItem = { in: form.start, out: form.end, cuts: extrasItem?.cuts || [] };
  const kept = keepRanges(cutItem);
  const relCuts = [];
  kept.forEach((r, i) => { const from = i === 0 ? form.start : kept[i - 1].out; if (r.in - from > 0.02) relCuts.push({ start: r3(from - form.start), end: r3(r.in - form.start) }); });
  if (form.end - kept[kept.length - 1].out > 0.02) relCuts.push({ start: r3(kept[kept.length - 1].out - form.start), end: r3(duration) });
  const finalDur = keptDuration(cutItem);
  const outNow = cutTime(cutItem, relNow);
  const removeCut = (i) => { const c = relCuts[i]; if (c) setItem({ cuts: (extrasItem.cuts || []).filter((k) => !(k.start < form.start + c.end + 0.01 && k.end > form.start + c.start - 0.01)) }); };
  const zoomNow = extrasItem ? zoomAt(extrasItem.zooms, relNow, duration) : 1;
  const bar = extras?.progressBar;
  const fx = extras?.audioFx || {};
  const look = { enabled: false, amount: 0.6, faceLight: 0.6, lightX: 0.5, lightY: 0.36, ...(extras?.look || {}) };
  const hasMusic = Boolean(extrasItem?.music?.length);
  const setComp = (patch, label) => changeExtras({ ...extras, ...patch }, label);
  const assetKind = (id) => assets.find((a) => a.id === id)?.kind;
  const videoSrc = proxyOn ? projectsApi.proxyUrl(project.id) : projectsApi.sourceUrl(project.id);

  const captionLayer = (layer) => form.editor.captionsEnabled && !liveOverlays.some((o) => o.hideCaptions) && <CaptionOverlay captions={relCaptions} current={relNow} style={styleBase} layout={layout} scale={previewScale} defaultFont={caps?.defaultFont} faces={faceZones} layer={layer} card={cardScene} />;
  const safe = safeArea(layout, true);
  const selOverlay = extrasSub?.kind === 'overlay' ? liveOverlays.find((o) => o.id === extrasSub.id) : null;

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ label: 'Dashboard', to: '/app' }, { label: project.title, to: `/app/projects/${project.id}` }, { label: 'Clip editor' }]}
        title={<input className="input input-ghost input-lg w-full max-w-xl px-0 text-2xl font-bold" value={form.title} onChange={(e) => update({ title: e.target.value })} aria-label="Clip title" />}
        subtitle={`${formatDuration(form.start, { ms: true })} → ${formatDuration(form.end, { ms: true })} · ${duration.toFixed(1)}s${relCuts.length ? ` (${finalDur.toFixed(1)}s after cutting pauses)` : ''} · ${data.clip.reason}`}
        actions={
          <>
            <div className="join">
              <button className="btn btn-ghost btn-sm join-item" onClick={undo} disabled={!history.past.length} title="Undo (Ctrl+Z)" aria-label="Undo"><Undo2 size={14} /></button>
              <button className="btn btn-ghost btn-sm join-item" onClick={redo} disabled={!history.future.length} title="Redo (Ctrl+Shift+Z)" aria-label="Redo"><Redo2 size={14} /></button>
            </div>
            <button className="btn btn-outline btn-sm" onClick={() => save({ rerender: true })} disabled={saving}><RefreshCw size={14} /> Save & re-render preview</button>
            <button className="btn btn-primary btn-sm" onClick={() => save()} disabled={saving || !(dirty || extrasDirty)} title="Save (Ctrl+S)">{saving ? <Spinner /> : <Save size={14} />} Save</button>
            <button className="btn btn-secondary btn-sm" onClick={doExport}><Download size={14} /> Export</button>
            <button className="btn btn-ghost btn-sm" onClick={duplicate} title="Make a second copy of this clip with everything on it (for another shape or version)" aria-label="Duplicate clip"><Copy size={14} /></button>
            <button className="btn btn-ghost btn-sm text-error" onClick={remove} aria-label="Delete clip"><Trash2 size={14} /></button>
          </>
        }
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        {/* Preview */}
        <div className="min-w-0">
          <div ref={previewBox} className="card-surface flex flex-col items-center p-3 sm:p-4">
            <div className="relative isolate overflow-hidden rounded-lg bg-black" style={{ width: layout.width * previewScale, height: layout.height * previewScale, maxWidth: '100%' }}>
              <video
                ref={videoRef}
                src={videoSrc}
                preload="auto"
                playsInline
                onLoadedMetadata={() => { const t = resumeAt.current; resumeAt.current = null; seekTo(t !== null && t >= form.start && t <= form.end ? t : form.start); }}
                onWaiting={() => markBusy(true)}
                onSeeking={() => markBusy(true)}
                onSeeked={() => markBusy(false)}
                onCanPlay={() => markBusy(false)}
                onPlaying={() => markBusy(false)}
                onError={() => { markBusy(false); if (proxyOn) { resumeAt.current = current; setProxyOn(false); setProxyState('failed'); } else setVideoError(true); }}
                style={{ position: 'absolute', width: 2, height: 2, opacity: 0, pointerEvents: 'none' }}
                muted={!form.editor.audioEnabled}
              />
              {/* music and sound effects are heard live, in step with the playhead */}
              {/* with pauses cut, music runs on the finished video's clock (it keeps playing across a cut, as in the export) */}
              {extrasItem && [...(extrasItem.music || []), ...(extrasItem.sfx || [])].map((x) => <AttachmentAudio key={x.id} item={relCuts.length ? { ...x, at: cutTime(cutItem, x.at || 0) } : x} rel={relCuts.length ? outNow : relNow} playing={playing} clipDur={finalDur} />)}
              {/* punch-in zoom: the picture moves closer around the same point the export zooms to */}
              {/* reel theme, stage 1: grade and effects on the picture, and the picture card with the caption lines that go behind it */}
              <ThemePicture themed={themed} width={layout.width * previewScale} height={layout.height * previewScale} back={captionLayer('back')}>
              <div style={{ transform: zoomNow > 1.0005 ? `scale(${zoomNow})` : undefined, transformOrigin: `${ZOOM_ORIGIN.x * 100}% ${ZOOM_ORIGIN.y * 100}%` }} data-testid="preview-zoom" data-zoom={zoomNow.toFixed(3)}>
                {/* studio look: a close match of the export's grade and light, drawn with CSS */}
                <div ref={pictureRef} className="relative" data-testid="preview-look" data-look={look.enabled ? 'on' : 'off'} style={look.enabled ? { filter: `contrast(${(1 + 0.12 * look.amount).toFixed(3)}) saturate(${(1 + 0.22 * look.amount).toFixed(3)}) brightness(${(1 + 0.06 * look.faceLight).toFixed(3)})` } : undefined}>
                  <LayoutCanvas videoRef={videoRef} layout={layout} displayWidth={layout.width * previewScale} displayHeight={layout.height * previewScale} sourceWidth={source.width} />
                  {look.enabled && look.faceLight > 0 && <div className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(ellipse 85% 60% at ${look.lightX * 100}% ${look.lightY * 100}%, rgba(0,0,0,0) 35%, rgba(0,0,0,${(0.75 * look.faceLight).toFixed(2)}) 100%)` }} />}
                </div>
              </div>
              </ThemePicture>
              {/* overlays sit under the captions, as in the export (captions are burned last) */}
              {liveOverlays.map((o) => <OverlayVideo key={o.id} overlay={o} rel={relNow} clipDur={duration} playing={playing} selected={extrasSub?.id === o.id} image={assetKind(o.asset) === 'image'} />)}
              {bar?.enabled && <div className="pointer-events-none absolute left-0 z-10" data-testid="preview-progress" style={{ [bar.position === 'top' ? 'top' : 'bottom']: 0, height: `${(bar.height ?? 0.004) * 100}%`, width: `${Math.min(100, (outNow / Math.max(0.1, finalDur)) * 100)}%`, background: bar.color || '#FFD400' }} />}
              <PreviewDrag layout={layout} source={source} scale={previewScale} targets={dragTargets} focus={{ x: form.editor.focusX, y: form.editor.focusY }} onRegion={dragRegion} onFocus={(pos) => updateEditor(pos)} overlay={selOverlay} onOverlayBox={(box) => changeExtras(updateAttachment(extras, extrasItem.id, 'overlay', selOverlay.id, { box }), 'Move overlay box')} />
              {extrasItem && <TitleLayer texts={extrasItem.texts} rel={relNow} clipDur={duration} frameHeight={layout.height * previewScale} defaultFont={caps?.defaultFont} selectedId={extrasSub?.kind === 'text' ? extrasSub.id : null} onSelect={(t) => setExtrasSub({ kind: 'text', id: t.id })} onMove={(t, pos) => changeExtras(updateAttachment(extras, extrasItem.id, 'text', t.id, pos), 'Move title')} />}
              {/* reel theme, stage 2: light leak, grain, bars and fades over everything but the captions, which are burned last */}
              <ThemeFinish themed={themed} width={layout.width * previewScale} height={layout.height * previewScale} />
              <div className="pointer-events-none absolute inset-0" style={{ zIndex: 26 }}>{captionLayer('front')}</div>
              {showSafe && safe.tall && <><div className="pointer-events-none absolute inset-x-0 top-0 z-30 border-b border-dashed border-white/80 bg-red-500/25" style={{ height: `${safe.top * 100}%` }} data-testid="safe-zone" /><div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 border-t border-dashed border-white/80 bg-red-500/25" style={{ height: `${(1 - safe.bottom) * 100}%` }} /></>}
              {(videoBusy || videoError) && <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/50 px-3 text-center text-xs text-white" data-testid="video-loading" role="status">{videoError ? 'The video could not be loaded.' : <><Spinner /> Loading video…</>}</div>}
            </div>
            <div className="mt-3 flex w-full items-center gap-2">
              <button className="btn btn-sm btn-circle" onClick={() => seekTo(form.start)} aria-label="Back to start"><SkipBack size={16} /></button>
              <button className="btn btn-primary btn-sm btn-circle" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <input type="range" className="range range-primary range-xs flex-1" min={form.start} max={form.end} step="0.05" value={Math.min(Math.max(current, form.start), form.end)} onChange={(e) => seekTo(Number(e.target.value))} />
              {rate !== 1 && <span className="badge badge-warning badge-sm" title="Playback speed (L faster, J slower, K stops)">{rate}x</span>}
              <span className="w-24 text-right font-mono text-xs">{formatDuration(Math.max(0, current - form.start), { ms: true })} / {duration.toFixed(1)}s</span>
              <button className="btn btn-ghost btn-xs" onClick={downloadCover} title="Download this frame, framed like the export, as a cover image for the post" aria-label="Save this frame as a cover image"><ImageDown size={14} /> Cover</button>
            </div>
            {(proxyOn || proxyState === 'rendering') && <p className="mt-1 w-full text-[11px] text-base-content/50" data-testid="proxy-note">{proxyOn ? 'Playing a light 720p editing copy, so seeking is quick. Exports use the original video.' : 'A light editing copy of this video is being made in the background; seeking gets quicker when it is ready.'}</p>}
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
            <div className="mb-2 flex flex-wrap items-center gap-1" data-testid="find-replace">
              <Search size={13} className="text-base-content/60" />
              <input className="input input-bordered input-xs w-32" placeholder="Find a word" value={fr.find} onChange={(e) => setFr({ ...fr, find: e.target.value })} aria-label="Find in captions" />
              <input className="input input-bordered input-xs w-32" placeholder="Replace with" value={fr.replace} onChange={(e) => setFr({ ...fr, replace: e.target.value })} aria-label="Replace with" />
              <button type="button" className="btn btn-outline btn-xs" disabled={!frCount} onClick={replaceHere} title="Replace every match in this clip (whole words, any letter case)"><Replace size={12} /> Replace here{fr.find.trim() ? ` (${frCount})` : ''}</button>
              <button type="button" className="btn btn-outline btn-xs" disabled={!fr.find.trim() || batch} onClick={replaceEverywhere} title="Fix the same word in the captions of every clip of this project"><CopyCheck size={12} /> Replace in all clips</button>
            </div>
            <SpellCheck captions={form.captions} onFix={(pairs) => { const r = applyFixes(form.captions, pairs); if (r.count) update({ captions: r.captions }, ''); }} />
            <ul className="scrollbar-thin max-h-72 space-y-1 overflow-auto">
              {form.captions.map((c, i) => (
                <li key={i} className={`flex flex-wrap items-center gap-1 rounded p-1 sm:flex-nowrap ${activeCaption === c ? 'bg-primary/10' : ''}`}>
                  <input className="input input-bordered input-xs w-20 font-mono" defaultValue={formatDuration(c.start, { ms: true })} key={`s${i}-${c.start}`} onBlur={(e) => { const t = parseTimestamp(e.target.value); if (!Number.isNaN(t)) update({ captions: form.captions.map((x, k) => (k === i ? { ...x, start: t } : x)) }); }} />
                  <input className="input input-bordered input-xs w-20 font-mono" defaultValue={formatDuration(c.end, { ms: true })} key={`e${i}-${c.end}`} onBlur={(e) => { const t = parseTimestamp(e.target.value); if (!Number.isNaN(t)) update({ captions: form.captions.map((x, k) => (k === i ? { ...x, end: t } : x)) }); }} />
                  <input className="input input-bordered input-xs order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1" value={c.text} onChange={(e) => update({ captions: form.captions.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) })} />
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
              <input ref={fileRef} type="file" className="hidden" multiple accept=".mp3,.wav,.aac,.m4a,.ogg,.flac,.mp4,.mov,.webm,.mkv,.m4v,.png,.jpg,.jpeg,.webp,audio/*,video/*,image/png,image/jpeg,image/webp" onChange={(e) => { uploadFiles([...e.target.files]); e.target.value = ''; }} />
            </div>
            {uploading && <div className="mb-2 text-xs">Uploading {uploading.name}… <progress className="progress progress-primary h-1 w-full" value={uploading.progress * 100} max="100" /></div>}
            <p className="mb-2 text-xs text-base-content/60">Picture-in-picture video, images (logo, sticker), music and sound effects for this clip only. Times count from the start of the clip; they are saved with the clip and burned into its export.{extrasCounts.overlays + extrasCounts.audio > 0 ? ' The Export button renders the clip with these included.' : ''}</p>
            {extras && extrasItem ? (
              <ClipExtras plain comp={extras} ctx={{ project, clips: [data.clip], assets }} item={extrasItem} position={{ start: 0, end: itemDuration(extrasItem), duration: itemDuration(extrasItem) }} playhead={relNow} sub={extrasSub} onSelectSub={setExtrasSub} onChange={changeExtras} />
            ) : <p className="text-sm text-base-content/60">Loading…</p>}
          </div>

          {/* Titles, punch-in zooms and cut-out pauses */}
          {extras && extrasItem && (
            <div className="card-surface mt-4 p-4">
              <h2 className="mb-2 font-semibold">Titles, zoom &amp; pauses</h2>
              <ClipTitles comp={extras} item={extrasItem} clipDur={duration} playhead={relNow} captions={relCaptions} sub={extrasSub} onSelectSub={setExtrasSub} onChange={changeExtras} fonts={caps?.fonts || []} cuts={relCuts} savedSeconds={duration - finalDur} onFindPauses={findPauses} finding={finding} onRestoreCuts={() => setItem({ cuts: [] })} onRemoveCut={removeCut} />
            </div>
          )}

          {/* Timeline of this clip: video, captions, overlays, music and sound effects against the playhead */}
          {extras && extrasItem && (
            <div className="card-surface mt-4 p-4">
              <h2 className="mb-2 font-semibold">Timeline</h2>
              <ClipTimeline
                comp={extras}
                ctx={{ project, clips: [data.clip], assets }}
                item={extrasItem}
                title={form.title}
                clipDur={duration}
                captions={relCaptions}
                captionsEnabled={form.editor.captionsEnabled}
                playhead={Math.min(duration, relNow)}
                playing={playing}
                sub={extrasSub}
                onSelectSub={setExtrasSub}
                onChange={(next) => changeExtras(next)}
                onSeek={(t) => seekTo(form.start + Math.max(0, Math.min(duration, t)))}
                onTogglePlay={togglePlay}
                onUndo={undo}
                canUndo={history.past.length > 0}
                onRedo={redo}
                canRedo={history.future.length > 0}
                onSave={() => { if ((dirty || extrasDirty) && !saving) save(); }}
                trimRoom={{ before: form.start, after: Math.max(0, source.duration - form.end) }}
                onTrim={trimBy}
                onCaptionChange={retimeCaption}
                wave={wave && wave.start === form.start && wave.end === form.end ? wave.peaks : null}
                waves={waves}
                cuts={relCuts}
                onRemoveCut={removeCut}
                onStep={step}
                onShuttle={shuttle}
              />
            </div>
          )}
        </div>

        {/* Controls */}
        <aside className="min-w-0 space-y-4">
          <div role="tablist" aria-label="Settings" className="tabs tabs-boxed">
            {TABS.map(({ id, label, Icon }) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={`tab h-auto min-h-8 flex-1 flex-nowrap gap-1.5 whitespace-nowrap px-1.5 text-xs ${tab === id ? 'tab-active' : ''}`} onClick={() => setTab(id)}><Icon size={14} /> {label}</button>)}
          </div>
          {tab === 'frame' && (
            <>
          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Layout</h2>
            <LayoutPicker value={form.framing.layout} onChange={setLayout} compact />
            <p className="mt-2 flex items-center gap-1.5 text-xs text-info"><Move size={12} className="shrink-0" /> Drag the picture in the preview to move it. The sliders here do the same thing.</p>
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
                      <Field label={<IconLabel icon={MoveHorizontal}>Left / right</IconLabel>}><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cx} onChange={(e) => updateRegion(i, { cx: Number(e.target.value) })} /></Field>
                      <Field label={<IconLabel icon={MoveVertical}>Up / down</IconLabel>}><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cy} onChange={(e) => updateRegion(i, { cy: Number(e.target.value) })} /></Field>
                    </div>
                    {fixedLayout !== 'fill' && <Field label={<IconLabel icon={ZoomIn}>Zoom</IconLabel>}><input type="range" min="0.08" max="0.6" step="0.01" className="range range-xs" value={r.h} onChange={(e) => updateRegion(i, { h: Number(e.target.value), w: Number(e.target.value) * 0.56 })} /></Field>}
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
                        <Field label={<IconLabel icon={MoveHorizontal}>Left / right</IconLabel>}><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cx} onChange={(e) => updateShot(shotIndex, { regions: shotRegions.map((x, k) => (k === i ? { ...x, cx: Number(e.target.value) } : x)) })} /></Field>
                        <Field label={<IconLabel icon={MoveVertical}>Up / down</IconLabel>}><input type="range" min="0" max="1" step="0.005" className="range range-xs" value={r.cy} onChange={(e) => updateShot(shotIndex, { regions: shotRegions.map((x, k) => (k === i ? { ...x, cy: Number(e.target.value) } : x)) })} /></Field>
                      </div>
                      {shot.layout !== 'fill' && <Field label={<IconLabel icon={ZoomIn}>Zoom</IconLabel>}><input type="range" min="0.08" max="0.6" step="0.01" className="range range-xs" value={r.h} onChange={(e) => updateShot(shotIndex, { regions: shotRegions.map((x, k) => (k === i ? { ...x, h: Number(e.target.value), w: Number(e.target.value) * 0.56 } : x)) })} /></Field>}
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
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-outline btn-xs" onClick={() => update({ start: Math.min(current, form.end - 1) })}>Set start = playhead</button>
              <button className="btn btn-outline btn-xs" onClick={() => update({ end: Math.max(current, form.start + 1) })}>Set end = playhead</button>
            </div>
            <p className="mt-1 text-xs text-base-content/60">Source length {formatDuration(source.duration)}. Changing the range re-renders the preview on save.</p>
          </div>

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Shape of the video</h2>
            <AspectPicker value={form.editor.aspectRatio} onChange={(r) => updateEditor({ aspectRatio: r })} sourceRatio={source.width / source.height} />
            {!shots.length && fixedLayout === 'fill' && form.framing.regions.length === 0 && (
              <>
                {layout.bands[0].crop.w < source.width - 1 && <Field label={<IconLabel icon={MoveHorizontal}>Left / right</IconLabel>}><input type="range" min="0" max="1" step="0.01" className="range range-xs" value={form.editor.focusX} onChange={(e) => updateEditor({ focusX: Number(e.target.value) })} /></Field>}
                {layout.bands[0].crop.h < source.height - 1 && <Field label={<IconLabel icon={MoveVertical}>Up / down</IconLabel>}><input type="range" min="0" max="1" step="0.01" className="range range-xs" value={form.editor.focusY} onChange={(e) => updateEditor({ focusY: Number(e.target.value) })} /></Field>}
              </>
            )}
            <p className="mt-2 text-xs text-base-content/60">Resolution, file format and the ready-made export presets are on the Audio &amp; export tab.</p>
          </div>

          <div className="card-surface p-4" data-testid="clip-templates">
            <h2 className="mb-1 flex items-center gap-1.5 font-semibold"><LayoutTemplate size={15} /> Clip templates</h2>
            <p className="mb-2 text-xs text-base-content/60">The whole look of a clip under one name: shape, caption look, layout, titles, zooms, overlays, music and the audio settings. One click puts it on this clip.</p>
            {templates.length > 0 && (
              <ul className="mb-2 space-y-1">
                {templates.map((t) => (
                  <li key={t.id} className="flex items-center gap-1 rounded border border-base-300 bg-base-200/40 px-2 py-1 text-xs">
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{t.name}</span><span className="block truncate text-[11px] text-base-content/60">{templateSummary(t)}{t.projectId !== project.id ? ' · from another project' : ''}</span></span>
                    <button type="button" className="btn btn-primary btn-xs" onClick={() => applyTpl(t)}>Use</button>
                    <button type="button" className="btn btn-ghost btn-xs text-error" onClick={() => deleteTemplate(t.id)} aria-label={`Delete template ${t.name}`}><Trash2 size={11} /></button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="btn btn-outline btn-xs" onClick={saveTemplate} disabled={!extras}><Plus size={12} /> Save this clip as a template</button>
          </div>
            </>
          )}

          {tab === 'theme' && (
            <>
              <ThemeLibrary theme={theme} frame={layout} still={still} captions={relCaptions} defaultFont={caps?.defaultFont} custom={myThemes} onApply={putTheme} onReset={putTheme} onRemove={() => setTheme(null)} onSave={saveTheme} onDeleteCustom={deleteTheme} onAddTitles={addThemeTitles} onRefreshStill={snapStill} />
              <EffectsPanel theme={theme} onChange={setTheme} />
            </>
          )}

          {tab === 'captions' && (
          <div className="card-surface p-4" data-testid="caption-settings">
            <h2 className="mb-2 font-semibold">Captions</h2>
            <label className="label cursor-pointer justify-start gap-2"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={form.editor.captionsEnabled} onChange={(e) => updateEditor({ captionsEnabled: e.target.checked })} /><span className="label-text">Burn captions into export</span></label>
            <Group label="Ready-made looks">
              <PresetPicker style={{ ...styleBase, animation: currentAnimation, uppercase: upperOn }} custom={customPresets} onApply={(st) => updateStyle(st)} onSave={savePreset} onDelete={deletePreset} />
              <button type="button" className="btn btn-outline btn-xs mt-2" onClick={applyStyleToAll} disabled={batch} title="Copy this caption look to every other clip of this project">{batch ? <Spinner /> : <CopyCheck size={12} />} Use this look on all clips</button>
            </Group>
            <Group label="Animation">
              <AnimationPicker value={currentAnimation} options={animations} onChange={(a) => updateStyle({ animation: a })} color={styleBase.fontColor} highlight={styleBase.highlightColor || '#FFD400'} />
              <p className="mt-1 text-xs text-base-content/60">{ANIMATION_INFO[currentAnimation]?.description} Words are timed to the audio using the transcript&apos;s word timestamps.</p>
            </Group>
            <Group label="Position"><PositionPicker value={styleBase.position} onChange={(position) => updateStyle({ position })} /></Group>
            <Group label="Text style"><StyleToggles style={styleBase} uppercase={upperOn} onChange={(patch) => updateStyle(patch)} /></Group>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <Field label={`Font size ${styleBase.fontSize}`}><input type="range" min="12" max="160" className="range range-xs" value={styleBase.fontSize} onChange={(e) => updateStyle({ fontSize: Number(e.target.value) })} /></Field>
              {(caps?.fonts?.length || 0) > 1 && <Field label="Font"><select className="select select-bordered select-sm w-full" value={styleBase.font || ''} onChange={(e) => updateStyle({ font: e.target.value || null })} aria-label="Caption font"><option value="">Default ({caps.defaultFont})</option>{caps.fonts.filter((f) => f !== caps.defaultFont).map((f) => <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>{f}</option>)}</select></Field>}
              <Field label="Words per line"><select className="select select-bordered select-sm w-full" value={styleBase.maxWordsPerLine || 4} onChange={(e) => updateStyle({ maxWordsPerLine: Number(e.target.value) })} disabled={currentAnimation === 'none'}>{[1, 2, 3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
              <Field label="Text colour"><input type="color" className="h-8 w-full cursor-pointer rounded" value={styleBase.fontColor} onChange={(e) => updateStyle({ fontColor: e.target.value.toUpperCase() })} /></Field>
              <Field label="Highlight colour"><input type="color" className="h-8 w-full cursor-pointer rounded" value={styleBase.highlightColor || '#FFD400'} onChange={(e) => updateStyle({ highlightColor: e.target.value.toUpperCase() })} disabled={currentAnimation === 'none' || currentAnimation === 'reveal'} /></Field>
            </div>
            <CaptionDesign style={styleBase} fonts={caps?.fonts || []} defaultFont={caps?.defaultFont} cardScene={cardScene} frameTall={safe.tall} onChange={(patch, label) => update({ editor: { ...form.editor, captionStyle: { ...form.editor.captionStyle, ...patch } } }, label)} />
            {safe.tall && <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-sm" checked={showSafe} onChange={(e) => setShowSafe(e.target.checked)} /><span className="label-text">Show Instagram&apos;s covered areas on the preview</span></label>}
          </div>
          )}

          {tab === 'export' && (
            <>
          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Audio</h2>
            <label className="label cursor-pointer justify-start gap-2"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={form.editor.audioEnabled} onChange={(e) => updateEditor({ audioEnabled: e.target.checked })} /><span className="label-text">Keep original audio</span></label>
            <Field label={`Volume ${Math.round(form.editor.volume * 100)}%`}><input type="range" min="0" max="2" step="0.05" className="range range-xs" value={form.editor.volume} disabled={!form.editor.audioEnabled} onChange={(e) => updateEditor({ volume: Number(e.target.value) })} /></Field>
            {extras && (
              <div className="mt-2 border-t border-base-300 pt-2" data-testid="audio-fx">
                <div className="flex items-center gap-1.5 pb-1 text-sm font-medium"><AudioLines size={14} /> Sound clean-up</div>
                <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={Boolean(fx.ducking)} onChange={(e) => setComp({ audioFx: { ...fx, ducking: e.target.checked } }, 'audiofx')} /><span className="label-text">Lower the music while someone speaks</span></label>
                {fx.ducking && <Field label={`How much: ${Math.round((fx.duckAmount ?? 0.6) * 100)}%`}><input type="range" min="0.1" max="1" step="0.05" className="range range-xs" value={fx.duckAmount ?? 0.6} onChange={(e) => setComp({ audioFx: { ...fx, duckAmount: Number(e.target.value) } }, 'audiofx')} /></Field>}
                {fx.ducking && !hasMusic && <p className="text-[11px] text-warning">This clip has no music yet, so there is nothing to lower.</p>}
                <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={Boolean(fx.normalize)} onChange={(e) => setComp({ audioFx: { ...fx, normalize: e.target.checked } }, 'audiofx')} /><span className="label-text">Even loudness for every clip</span></label>
                <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={Boolean(fx.denoise)} onChange={(e) => setComp({ audioFx: { ...fx, denoise: e.target.checked } }, 'audiofx')} /><span className="label-text">Reduce background hiss</span></label>
                <p className="text-[11px] text-base-content/50">These are applied when the clip is exported; the preview here plays the sound as it is.</p>
              </div>
            )}
          </div>

          {extras && (
            <div className="card-surface p-4" data-testid="progress-bar">
              <h2 className="mb-1 flex items-center gap-1.5 font-semibold"><Gauge size={15} /> Progress bar</h2>
              <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={Boolean(bar?.enabled)} onChange={(e) => setComp({ progressBar: { color: '#FFD400', position: 'bottom', height: 0.004, ...bar, enabled: e.target.checked } }, 'bar')} /><span className="label-text">Show a bar that fills as the video plays</span></label>
              {bar?.enabled && (
                <div className="mt-1 flex flex-wrap items-end gap-3">
                  <label className="flex flex-col text-[11px]">Colour<input type="color" className="h-7 w-10 cursor-pointer rounded" value={bar.color || '#FFD400'} onChange={(e) => setComp({ progressBar: { ...bar, color: e.target.value.toUpperCase() } }, 'bar')} aria-label="Progress bar colour" /></label>
                  <div className="join">{['top', 'bottom'].map((pos) => <button key={pos} type="button" className={`btn btn-xs join-item ${bar.position === pos || (pos === 'bottom' && bar.position !== 'top') ? 'btn-primary' : 'btn-outline'}`} onClick={() => setComp({ progressBar: { ...bar, position: pos } }, 'bar')}>{pos === 'top' ? 'Top' : 'Bottom'}</button>)}</div>
                  <label className="flex flex-1 flex-col text-[11px]">Thickness<input type="range" min="0.004" max="0.04" step="0.002" className="range range-xs mt-1" value={bar.height ?? 0.004} onChange={(e) => setComp({ progressBar: { ...bar, height: Number(e.target.value) } }, 'bar')} /></label>
                </div>
              )}
            </div>
          )}

          <div className="card-surface p-4" data-testid="export-settings">
            <h2 className="mb-1 font-semibold">Export settings</h2>
            {extras && (
              <div className="mt-2 border-t border-base-300 pt-2" data-testid="look-fx">
                <div className="flex items-center gap-1.5 pb-1 text-sm font-medium"><Sparkles size={14} /> Studio look</div>
                <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={look.enabled} onChange={(e) => setComp({ look: { ...look, enabled: e.target.checked } }, 'look')} /><span className="label-text">Sharper picture, richer colour and light on the person</span></label>
                {look.enabled && (
                  <>
                    <Field label={`Light on the person: ${Math.round(look.faceLight * 100)}%`}><input type="range" min="0" max="1" step="0.05" className="range range-xs" value={look.faceLight} onChange={(e) => setComp({ look: { ...look, faceLight: Number(e.target.value) } }, 'look')} /></Field>
                    <Field label={`Sharpness and colour: ${Math.round(look.amount * 100)}%`}><input type="range" min="0" max="1" step="0.05" className="range range-xs" value={look.amount} onChange={(e) => setComp({ look: { ...look, amount: Number(e.target.value) } }, 'look')} /></Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Light: left / right"><input type="range" min="0" max="1" step="0.02" className="range range-xs" value={look.lightX} onChange={(e) => setComp({ look: { ...look, lightX: Number(e.target.value) } }, 'look')} /></Field>
                      <Field label="Light: up / down"><input type="range" min="0" max="1" step="0.02" className="range range-xs" value={look.lightY} onChange={(e) => setComp({ look: { ...look, lightY: Number(e.target.value) } }, 'look')} /></Field>
                    </div>
                    <p className="text-[11px] text-base-content/50">The preview shows the colour and the light closely; the extra sharpness only shows in the export. The light stays where you put it, it does not follow a moving face.</p>
                  </>
                )}
              </div>
            )}
            <Group label="Where is it going?"><ExportPresets editor={form.editor} onApply={(set) => updateEditor(set)} /></Group>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <Field label="Resolution"><select className="select select-bordered select-sm w-full" value={form.editor.resolution} onChange={(e) => updateEditor({ resolution: e.target.value })}>{['source', '480p', '720p', '1080p', '2160p'].map((r) => <option key={r} value={r}>{r === '2160p' ? '4K (2160p)' : r}</option>)}</select></Field>
              <Field label="Format"><select className="select select-bordered select-sm w-full" value={form.editor.format} onChange={(e) => updateEditor({ format: e.target.value })}>{(caps?.formats || ['mp4']).map((f) => <option key={f} value={f}>{f}</option>)}</select></Field>
            </div>
            {form.editor.resolution === '2160p' && <p className="mt-1 text-[11px] text-warning" data-testid="note-4k">4K scales the picture up from the source ({source.width}×{source.height}), so the file is bigger and the export is several times slower, but it cannot add detail the source does not have.</p>}
            <button type="button" className="btn btn-outline btn-xs mt-2" onClick={applyExportToAll} disabled={batch} title="Copy the shape, resolution and format to every other clip of this project">{batch ? <Spinner /> : <CopyCheck size={12} />} Use these settings on all clips</button>
          </div>

          <div className="card-surface p-4">
            <h2 className="mb-2 font-semibold">Exports of this clip</h2>
            {mergedExports.length === 0 ? <p className="text-sm text-base-content/60">None yet.</p> : (
              <ul className="space-y-2 text-sm">
                {mergedExports.map((e) => (
                  <li key={e.id} className="rounded bg-base-300/50 p-2">
                    <div className="flex items-center justify-between gap-2"><span>{e.settings?.timeline ? 'With titles / overlays / sound / cuts' : `${LAYOUT_INFO[e.settings?.framing?.layout]?.label || 'Auto'}${e.settings?.framing?.segments?.length > 1 ? ` (${e.settings.framing.segments.length} shots)` : ''}`} · {e.settings?.editor?.aspectRatio} · {e.settings?.editor?.resolution} · {e.settings?.editor?.format}</span><StatusBadge status={e.status} /></div>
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
            </>
          )}
        </aside>
      </div>

    </div>
  );
}
