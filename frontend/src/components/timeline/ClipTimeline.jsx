import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Captions, Film, Layers, Magnet, Maximize2, Music, Redo2, Scissors, Trash2, Type, Undo2, Volume2, ZoomIn, ZoomOut } from 'lucide-react';
import { useDrag, Ruler } from './Tracks.jsx';
import { CLIP_ROW_KINDS, ATTACHMENT_LABEL, attachmentsOf, itemDuration, mediaDuration, updateAttachment, removeAttachment, setAttachments, splitAttachment } from '../../utils/timeline.js';
import { formatDuration } from '../../utils/format.js';

/**
 * The timeline of ONE clip in the clip editor: a ruler with the playhead and
 * a row each for the clip's video (with its waveform and cut-out pauses),
 * captions, overlays, titles, punch-in zooms, music and sound effects. Overlay / music / effect bars are dragged to move (`at`), trimmed
 * on their edges (`in` / `out`), selected by click (which opens their settings
 * in the card above), split at the playhead and removed. The video bar's
 * edges trim the clip itself (`onTrim`); caption blocks are dragged to move
 * or re-time a line (`onCaptionChange`) and clicked to seek to it. Dragged
 * edges snap to the playhead, to captions and to the other bars (hold Alt to
 * place freely). Attachment changes go through `onChange(nextComposition)`;
 * all times are seconds from the clip's start.
 */
const r3 = (n) => Math.round(n * 1000) / 1000;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const LABEL_W = 124;
const LANE_H = 30;
const MIN_LEN = 0.3;
const MIN_CAPTION = 0.2;
const MIN_CLIP = 1;
const SNAP_PX = 7;
const ROWS = {
  overlay: { label: 'Overlay', Icon: Layers, bar: 'bg-secondary/70 border-secondary text-secondary-content', empty: 'No overlays yet: choose a file above and press Add' },
  text: { label: 'Titles', Icon: Type, bar: 'bg-warning/70 border-warning text-warning-content', empty: 'No titles yet: add one in the Titles, zoom & pauses card' },
  zoom: { label: 'Zoom', Icon: Maximize2, bar: 'bg-success/70 border-success text-success-content', empty: 'No zooms yet: add one in the Titles, zoom & pauses card' },
  music: { label: 'Music', Icon: Music, bar: 'bg-accent/70 border-accent text-accent-content', empty: 'No music yet: choose a file above and press Add' },
  sfx: { label: 'Sound effects', Icon: Volume2, bar: 'bg-info/70 border-info text-info-content', empty: 'No sound effects yet: choose a file above and press Add' },
};

/** A waveform drawn from `peaks` (0..1 values): the part between `from` and `to` (fractions of the whole) fills `width` × `height`. */
function Wave({ peaks, from = 0, to = 1, width, height, color = 'rgba(255,255,255,0.8)' }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !peaks?.length) return;
    const w = Math.max(1, Math.min(4000, Math.round(width)));
    c.width = w; c.height = height;
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, height);
    g.fillStyle = color;
    const a = from * peaks.length, span = Math.max(1e-6, (to - from) * peaks.length);
    for (let x = 0; x < w; x += 1) {
      const i0 = Math.floor(a + (x / w) * span), i1 = Math.max(i0 + 1, Math.floor(a + ((x + 1) / w) * span));
      let p = 0;
      for (let i = Math.max(0, i0); i < i1 && i < peaks.length; i += 1) if (peaks[i] > p) p = peaks[i];
      const h = Math.max(1, p * height);
      g.fillRect(x, (height - h) / 2, 1, h);
    }
  }, [peaks, from, to, width, height, color]);
  if (!peaks?.length) return null;
  return <canvas ref={ref} data-testid="waveform" className="pointer-events-none absolute left-0 top-0" style={{ width, height }} />;
}

/** Puts bars that overlap in time on separate lanes so each one stays visible. */
function assignLanes(list, clipDur) {
  const ends = [], lane = {};
  for (const x of [...list].sort((a, b) => (a.at || 0) - (b.at || 0))) {
    const start = x.at || 0, end = Math.min(clipDur, start + itemDuration(x));
    let l = ends.findIndex((t) => t <= start + 0.001);
    if (l < 0) { l = ends.length; ends.push(end); } else ends[l] = end;
    lane[x.id] = l;
  }
  return { lane, count: Math.max(1, ends.length) };
}

/** The `at` / `in` / `out` an attachment gets when dragged by `dt` seconds in `mode` ('move' | 'in' | 'out'). */
export function dragPatch(x, mode, dt, clipDur, max) {
  const at = x.at || 0, dur = itemDuration(x);
  if (mode === 'move') return { at: r3(clamp(at + dt, 0, Math.max(at, clipDur - dur, 0))) };
  if (mode === 'in') {
    const d = clamp(dt, -Math.min(x.in, at), Math.max(0, dur - MIN_LEN));
    return { at: r3(at + d), in: r3(x.in + d) };
  }
  const lo = x.in + Math.min(MIN_LEN, dur);
  return { out: r3(clamp(x.out + dt, lo, Math.max(lo, Math.min(max, x.in + (clipDur - at))))) };
}

/** The start / end change of a caption dragged by `dt` seconds in `mode`, kept inside the clip. */
export function captionDelta(c, mode, dt, clipDur) {
  if (mode === 'move') { const d = clamp(dt, -c.start, Math.max(0, clipDur - c.end)); return { dStart: r3(d), dEnd: r3(d) }; }
  if (mode === 'in') return { dStart: r3(clamp(dt, -c.start, Math.max(0, c.end - c.start - MIN_CAPTION))), dEnd: 0 };
  return { dStart: 0, dEnd: r3(clamp(dt, -Math.max(0, c.end - c.start - MIN_CAPTION), Math.max(0, clipDur - c.end))) };
}

/** `dt` adjusted so that one of the dragged `edges` (times before the drag) lands on the nearest of `targets`, when within `threshold` seconds. */
export function snapDt(dt, edges, targets, threshold) {
  let best = null;
  for (const e of edges) for (const t of targets) { const off = t - (e + dt); if (Math.abs(off) <= threshold && (best === null || Math.abs(off) < Math.abs(best))) best = off; }
  return best === null ? dt : dt + best;
}

function RowLabel({ Icon, children, height }) {
  return <div className="sticky left-0 z-40 flex shrink-0 items-center gap-2 border-r border-base-300 bg-base-200 px-3 text-xs font-medium" style={{ width: LABEL_W, height }}><Icon size={14} className="shrink-0" />{children}</div>;
}

export default function ClipTimeline({ comp, ctx, item, title, clipDur, trimRoom = { before: 0, after: 0 }, captions, captionsEnabled = true, playhead, playing, sub, onSelectSub, onChange, onTrim, onCaptionChange, onSeek, onTogglePlay, onUndo, canUndo, onRedo, canRedo, onSave, wave, waves = {}, cuts = [], onRemoveCut, onStep, onShuttle }) {
  const dragStart = useDrag();
  const scrollRef = useRef(null);
  const [fit, setFit] = useState(0); // px per second at which the whole clip fits the card
  const [zoom, setZoom] = useState(1);
  const [ghost, setGhost] = useState(null); // live drag feedback { id, mode, dt } (dt already snapped)
  const ghostDt = useRef(0);
  const [snapOn, setSnapOn] = useState(true);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => setFit(Math.max(2, (el.clientWidth - LABEL_W - 16) / Math.max(1, clipDur)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [clipDur]);
  const pxPerSec = Math.min(240, (fit || 10) * zoom);
  const totalWidth = Math.max(clipDur * pxPerSec + 16, fit * clipDur + 16);

  const selected = sub ? attachmentsOf(item, sub.kind).find((x) => x.id === sub.id) || null : null;
  const selOffset = selected ? playhead - (selected.at || 0) : 0;
  const canSplit = Boolean(selected) && selOffset >= MIN_LEN && itemDuration(selected) - selOffset >= MIN_LEN;
  const label = (x, kind) => (kind === 'text' ? String(x.text || '').split('\n')[0] || 'Title' : kind === 'zoom' ? `Zoom +${Math.round((x.amount ?? 0.15) * 100)}%` : x.label || ctx.assets.find((a) => a.id === x.asset)?.name || ATTACHMENT_LABEL[kind]);

  const split = () => { if (canSplit) onChange(setAttachments(comp, item.id, sub.kind, splitAttachment(attachmentsOf(item, sub.kind), sub.id, playhead))); };
  const remove = () => { if (!selected) return; onChange(removeAttachment(comp, item.id, sub.kind, sub.id)); onSelectSub(null); };

  // keyboard: Space plays, S splits, Delete removes, Ctrl+Z undoes (never while typing in a field)
  const keys = useRef({});
  keys.current = { split, remove, onTogglePlay, onUndo, onRedo, onSave, onStep, onShuttle };
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      if (mod && key === 's') { e.preventDefault(); keys.current.onSave?.(); return; } // Ctrl+S saves from anywhere on the page
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
      if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) keys.current.onRedo?.(); else keys.current.onUndo(); }
      else if (mod && key === 'y') { e.preventDefault(); keys.current.onRedo?.(); }
      else if (e.ctrlKey || e.metaKey || e.altKey) return;
      else if (e.key === ' ') { if (['BUTTON', 'A'].includes(e.target.tagName)) return; e.preventDefault(); keys.current.onTogglePlay(); } // a focused button keeps its own Space
      // frame by frame with the arrows (Shift: a second), J / K / L to go back, stop and play faster
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { if (e.target.getAttribute?.('role') === 'tab' || !keys.current.onStep) return; e.preventDefault(); keys.current.onStep((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30)); }
      else if (['j', 'k', 'l'].includes(key) && keys.current.onShuttle) keys.current.onShuttle(key);
      else if (e.key.toLowerCase() === 's') keys.current.split();
      else if (e.key === 'Delete' || e.key === 'Backspace') keys.current.remove();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // keep the playhead in view while playing on a zoomed-in timeline
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    const x = playhead * pxPerSec, view = el.clientWidth - LABEL_W;
    if (x < el.scrollLeft || x > el.scrollLeft + view - 24) el.scrollLeft = Math.max(0, x - 40);
  }, [playhead, playing, pxPerSec]);

  const timeFromEvent = (e) => {
    const el = scrollRef.current, rect = el.getBoundingClientRect();
    return clamp((e.clientX - rect.left + el.scrollLeft - LABEL_W) / pxPerSec, 0, clipDur);
  };
  const scrub = (e) => { onSeek(timeFromEvent(e)); dragStart(e, null, (_dx, ev) => onSeek(timeFromEvent(ev)), () => {}); };
  const scrubEmpty = (e) => { if (e.target !== e.currentTarget) return; onSelectSub(null); scrub(e); };

  // ---- snapping: a dragged edge sticks to the playhead, the clip's ends, captions and the other bars ----
  const snapTargets = (skip) => {
    const t = [0, clipDur, playhead];
    captions.forEach((c, i) => { if (skip !== `c${i}`) t.push(c.start, c.end); });
    for (const kind of CLIP_ROW_KINDS) for (const x of attachmentsOf(item, kind)) if (skip !== x.id) t.push(x.at || 0, Math.min(clipDur, (x.at || 0) + itemDuration(x)));
    return t;
  };
  /** Runs a drag whose live, snapped offset (seconds) is kept in `ghost`; `edgesFor(mode)` are the times that may snap. */
  const dragWithSnap = (e, id, mode, edges, onDone, onClick) => {
    const targets = snapTargets(id);
    ghostDt.current = 0;
    dragStart(e, null, (dx, ev) => {
      const raw = dx / pxPerSec;
      ghostDt.current = snapOn && !ev.altKey ? snapDt(raw, edges, targets, SNAP_PX / pxPerSec) : raw;
      setGhost({ id, mode, dt: ghostDt.current });
    }, (_dx, moved) => {
      setGhost(null);
      if (!moved) { onClick?.(); return; }
      onDone(ghostDt.current);
    });
  };

  /** Titles, zooms and still images have no file behind them, so their left edge can also be pulled earlier (a file's start cannot go before 0). */
  const barPatch = (x, kind, mode, dt) => {
    const free = kind === 'text' || kind === 'zoom' || ctx.assets.find((a) => a.id === x.asset)?.kind === 'image';
    if (free && mode === 'in') {
      const at = x.at || 0, dur = itemDuration(x);
      const d = clamp(dt, -at, Math.max(0, dur - MIN_LEN));
      return { at: r3(at + d), in: 0, out: r3(dur - d) };
    }
    return dragPatch(x, mode, dt, clipDur, mediaDuration(x, ctx));
  };

  const barDrag = (e, x, kind, mode) => {
    const at = x.at || 0, end = Math.min(clipDur, at + itemDuration(x));
    dragWithSnap(e, x.id, mode, mode === 'move' ? [at, end] : mode === 'in' ? [at] : [end], (dt) => {
      onChange(updateAttachment(comp, item.id, kind, x.id, barPatch(x, kind, mode, dt)));
      onSelectSub({ kind, id: x.id });
    }, () => onSelectSub({ kind, id: x.id }));
  };

  const captionDrag = (e, c, i, mode) => dragWithSnap(e, `c${i}`, mode, mode === 'move' ? [c.start, c.end] : mode === 'in' ? [c.start] : [c.end], (dt) => {
    const d = captionDelta(c, mode, dt, clipDur);
    if (d.dStart || d.dEnd) onCaptionChange?.(c.index ?? i, d.dStart, d.dEnd);
  }, () => onSeek(c.start + 0.01));

  // the clip itself: its edges trim the range taken from the source video
  const trimLimit = (edge, dt) => (edge === 'start' ? clamp(dt, -trimRoom.before, Math.max(0, clipDur - MIN_CLIP)) : clamp(dt, -Math.max(0, clipDur - MIN_CLIP), trimRoom.after));
  const clipTrim = (e, edge) => dragWithSnap(e, 'clip', edge, [edge === 'start' ? 0 : clipDur], (dt) => { const d = r3(trimLimit(edge, dt)); if (d) onTrim?.(edge, d); });
  const clipGhost = ghost?.id === 'clip' ? trimLimit(ghost.mode, ghost.dt) : 0;
  const clipLeft = ghost?.id === 'clip' && ghost.mode === 'start' ? clipGhost : 0;
  const clipLen = clipDur - clipLeft + (ghost?.id === 'clip' && ghost.mode === 'end' ? clipGhost : 0);

  return (
    <div data-testid="clip-timeline">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <button type="button" className="btn btn-outline btn-xs" onClick={split} disabled={!canSplit} title={selected ? (canSplit ? `Split the selected item at ${formatDuration(playhead, { ms: true })} (S)` : 'Move the playhead inside the selected item first') : 'Click an overlay, music or sound effect bar first'}><Scissors size={12} /> Split at playhead</button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={remove} disabled={!selected} title="Remove the selected item (Delete)"><Trash2 size={12} /> Remove</button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={onUndo} disabled={!canUndo} title="Undo the last change (Ctrl+Z)"><Undo2 size={12} /> Undo</button>
        {onRedo && <button type="button" className="btn btn-ghost btn-xs" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)"><Redo2 size={12} /> Redo</button>}
        <span className="flex-1" />
        <button type="button" className={`btn btn-xs gap-1 ${snapOn ? 'btn-outline' : 'btn-ghost text-base-content/50'}`} aria-pressed={snapOn} onClick={() => setSnapOn((v) => !v)} title="Snapping: dragged edges stick to the playhead, captions and other bars. Hold Alt while dragging to place freely."><Magnet size={12} /> Snap {snapOn ? 'on' : 'off'}</button>
        <button type="button" className="btn btn-ghost btn-xs btn-circle" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} disabled={zoom <= 1} aria-label="Zoom out"><ZoomOut size={14} /></button>
        <button type="button" className="btn btn-ghost btn-xs btn-circle" onClick={() => setZoom((z) => z * 1.5)} disabled={pxPerSec >= 240} aria-label="Zoom in"><ZoomIn size={14} /></button>
      </div>

      <div ref={scrollRef} className="scrollbar-thin relative select-none overflow-x-auto overflow-y-hidden rounded-box border border-base-300 bg-base-100">
        <div className="relative" style={{ width: totalWidth + LABEL_W }}>
          <div className="flex">
            <div className="sticky left-0 z-40 shrink-0 border-b border-r border-base-300 bg-base-200" style={{ width: LABEL_W }} />
            <div className="cursor-pointer" onPointerDown={scrub} data-testid="clip-timeline-ruler"><Ruler duration={clipDur} pxPerSec={pxPerSec} width={totalWidth} /></div>
          </div>

          <div className="flex border-b border-base-300">
            <RowLabel Icon={Film} height={48}>Video</RowLabel>
            <div className="relative" style={{ width: totalWidth, height: 48 }} onPointerDown={scrubEmpty}>
              <div data-testid="clip-timeline-clip" title="Drag an edge to trim the clip; click to seek" className={`absolute top-1 h-10 cursor-pointer overflow-hidden rounded border border-primary bg-primary/70 text-xs text-primary-content ${ghost?.id === 'clip' ? 'opacity-80' : ''}`} style={{ left: clipLeft * pxPerSec, width: Math.max(8, clipLen * pxPerSec) }} onPointerDown={scrub}>
                <div className="truncate px-3 pt-0.5 font-semibold">{title}</div>
                <div className="px-3 text-[10px] opacity-80">{clipLen.toFixed(1)}s{ghost?.id === 'clip' ? ` (${clipGhost >= 0 ? '+' : ''}${clipGhost.toFixed(1)}s at the ${ghost.mode})` : ''}</div>
                {onTrim && <div data-testid="clip-trim-start" className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-black/30 hover:bg-white/50" onPointerDown={(e) => clipTrim(e, 'start')} />}
                {onTrim && <div data-testid="clip-trim-end" className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-black/30 hover:bg-white/50" onPointerDown={(e) => clipTrim(e, 'end')} />}
              </div>
              {/* the clip's own sound, so cuts and music can be lined up with the speech */}
              {wave?.length > 0 && <div className="pointer-events-none absolute left-0 top-[22px] opacity-60" style={{ width: clipDur * pxPerSec, height: 20 }}><Wave peaks={wave} width={clipDur * pxPerSec} height={20} /></div>}
              {/* cut-out pauses: striped gaps the playback jumps over; click one to put it back */}
              {cuts.map((c, i) => (
                <button key={`${c.start}-${c.end}`} type="button" data-testid="clip-timeline-cut" title={`Cut pause ${formatDuration(c.start, { ms: true })} → ${formatDuration(c.end, { ms: true })} (${(c.end - c.start).toFixed(1)}s). Click to put it back.`} className="absolute top-1 z-20 h-10 cursor-pointer border-x border-error/70 hover:brightness-125" style={{ left: c.start * pxPerSec, width: Math.max(3, (c.end - c.start) * pxPerSec), background: 'repeating-linear-gradient(135deg, rgba(0,0,0,0.75) 0 4px, rgba(120,120,120,0.75) 4px 8px)' }} onPointerDown={(e) => e.stopPropagation()} onClick={() => onRemoveCut?.(i)} />
              ))}
            </div>
          </div>

          <div className="flex border-b border-base-300">
            <RowLabel Icon={Captions} height={34}>Captions{!captionsEnabled && <span className="text-[10px] font-normal text-base-content/50">off</span>}</RowLabel>
            <div className={`relative ${captionsEnabled ? '' : 'opacity-40'}`} style={{ width: totalWidth, height: 34 }} onPointerDown={scrubEmpty}>
              {captions.map((c, i) => {
                const on = playhead >= c.start && playhead < c.end;
                const g = ghost?.id === `c${i}` ? captionDelta(c, ghost.mode, ghost.dt, clipDur) : { dStart: 0, dEnd: 0 };
                const start = c.start + g.dStart, end = c.end + g.dEnd;
                const width = Math.max(4, (end - start) * pxPerSec - 1);
                const handles = onCaptionChange && width >= 26; // a very narrow block only moves; zoom in to drag its edges
                return (
                  <div key={i} role="button" tabIndex={0} data-testid="clip-timeline-caption" title={`${formatDuration(start, { ms: true })} → ${formatDuration(end, { ms: true })} · ${c.text} · click to seek, drag to re-time`} className={`absolute top-1 h-[26px] overflow-hidden rounded border text-left text-[11px] ${onCaptionChange ? 'cursor-grab' : 'cursor-pointer'} ${on ? 'border-primary bg-primary/30' : 'border-base-300 bg-base-300/60 hover:bg-base-300'} ${ghost?.id === `c${i}` ? 'z-30 opacity-80' : ''}`} style={{ left: start * pxPerSec, width }} onPointerDown={(e) => (onCaptionChange ? captionDrag(e, c, i, 'move') : e.stopPropagation())} onClick={() => { if (!onCaptionChange) onSeek(c.start + 0.01); }} onKeyDown={(e) => { if (e.key === 'Enter') onSeek(c.start + 0.01); }}>
                    <div className="truncate px-1.5 leading-[24px]">{c.text}</div>
                    {handles && <div className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-primary/60" onPointerDown={(e) => captionDrag(e, c, i, 'in')} />}
                    {handles && <div className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-primary/60" onPointerDown={(e) => captionDrag(e, c, i, 'out')} />}
                  </div>
                );
              })}
              {captions.length === 0 && <div className="pointer-events-none absolute inset-0 flex items-center px-2 text-[11px] text-base-content/40">No captions in this clip</div>}
            </div>
          </div>

          {CLIP_ROW_KINDS.map((kind) => {
            const row = ROWS[kind];
            const list = attachmentsOf(item, kind);
            const { lane, count } = assignLanes(list, clipDur);
            const height = count * LANE_H + 6;
            return (
              <div key={kind} className="flex border-b border-base-300 last:border-b-0" data-testid={`clip-timeline-${kind}`}>
                <RowLabel Icon={row.Icon} height={height}>{row.label}</RowLabel>
                <div className="relative" style={{ width: totalWidth, height }} onPointerDown={scrubEmpty}>
                  {list.map((x) => {
                    const g = ghost?.id === x.id ? { ...x, ...barPatch(x, kind, ghost.mode, ghost.dt) } : x;
                    const at = g.at || 0;
                    const len = Math.max(0, Math.min(itemDuration(g), clipDur - at));
                    const isSel = sub?.kind === kind && sub.id === x.id;
                    const name = label(x, kind);
                    return (
                      <div
                        key={x.id}
                        role="button"
                        tabIndex={0}
                        data-testid="clip-timeline-bar"
                        title={`${name} · ${formatDuration(at, { ms: true })} → ${formatDuration(at + len, { ms: true })}${x.muted && kind !== 'overlay' ? ' · muted' : ''}`}
                        className={`absolute h-[26px] cursor-grab overflow-hidden rounded border text-[11px] ${row.bar} ${isSel ? 'ring-2 ring-white' : ''} ${ghost?.id === x.id ? 'opacity-80' : ''} ${x.muted && kind !== 'overlay' ? 'opacity-50' : ''}`}
                        style={{ left: at * pxPerSec, top: 3 + lane[x.id] * LANE_H, width: Math.max(10, len * pxPerSec), zIndex: ghost?.id === x.id ? 30 : 10 }}
                        onPointerDown={(e) => barDrag(e, x, kind, 'move')}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelectSub({ kind, id: x.id }); }}
                      >
                        {(kind === 'music' || kind === 'sfx') && waves[x.asset]?.duration > 0 && <Wave peaks={waves[x.asset].peaks} from={g.in / waves[x.asset].duration} to={Math.min(1, (g.in + len) / waves[x.asset].duration)} width={Math.max(10, len * pxPerSec)} height={24} color="rgba(0,0,0,0.35)" />}
                        <div className="relative truncate px-2.5 leading-[24px]">{name}</div>
                        <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-black/30 hover:bg-white/50" onPointerDown={(e) => barDrag(e, x, kind, 'in')} />
                        <div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-black/30 hover:bg-white/50" onPointerDown={(e) => barDrag(e, x, kind, 'out')} />
                      </div>
                    );
                  })}
                  {list.length === 0 && <div className="pointer-events-none absolute inset-0 flex items-center px-2 text-[11px] text-base-content/40">{row.empty}</div>}
                </div>
              </div>
            );
          })}

          {/* playhead and clip end */}
          <div className="pointer-events-none absolute top-0 z-30 h-full w-px bg-error" style={{ left: LABEL_W + playhead * pxPerSec }} data-testid="clip-timeline-playhead">
            <div className="-ml-[5px] h-0 w-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-error" />
          </div>
          <div className="pointer-events-none absolute top-0 z-20 h-full w-px bg-base-content/30" style={{ left: LABEL_W + clipDur * pxPerSec }} />
        </div>
      </div>
      <p className="mt-2 text-[11px] text-base-content/50">Drag a bar or a caption to move it, drag its edges to trim; the video bar&apos;s edges trim the clip. Click the ruler to seek. Space plays, ← → step one frame (Shift: one second), J / K / L go back, stop and play faster, S splits, Delete removes, Ctrl+Z undoes, Ctrl+S saves.</p>
    </div>
  );
}
