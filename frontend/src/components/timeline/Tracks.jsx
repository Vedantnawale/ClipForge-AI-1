import { useCallback, useRef, useState } from 'react';
import { Music, Film, Layers, Scissors, Shuffle, Volume2 } from 'lucide-react';
import { timelinePositions, mediaDuration, clampTransition, TRANSITION_INFO } from '../../utils/timeline.js';
import { formatDuration } from '../../utils/format.js';

/**
 * The timeline: a ruler and the video track, items laid end to end with
 * transition chips on the cuts. Each item carries its own overlays, music and
 * sound effects (shown as counts on the item and edited in the inspector when
 * the item is selected); there are no separate tracks for them. Items are
 * dragged to move/reorder, trimmed on their edges, selected by click. Every
 * change is reported through `onChange(nextComposition)`.
 */
const r3 = (n) => Math.round(n * 1000) / 1000;
const KIND_STYLES = { clip: 'bg-primary/70 border-primary', asset: 'bg-secondary/70 border-secondary', source: 'bg-info/70 border-info' };
const LABEL_W = 80;

export function useDrag() {
  const state = useRef(null);
  const start = useCallback((e, payload, onMove, onEnd) => {
    e.preventDefault();
    e.stopPropagation();
    state.current = { x0: e.clientX, payload, onMove, onEnd, moved: false };
    const move = (ev) => { if (!state.current) return; const dx = ev.clientX - state.current.x0; if (Math.abs(dx) > 2) state.current.moved = true; state.current.onMove(dx, ev); };
    const up = (ev) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); const s = state.current; state.current = null; if (s) s.onEnd(ev.clientX - s.x0, s.moved); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);
  return start;
}

export function Ruler({ duration, pxPerSec, width }) {
  const step = pxPerSec >= 120 ? 0.5 : pxPerSec >= 60 ? 1 : pxPerSec >= 25 ? 2 : pxPerSec >= 12 ? 5 : 10;
  const marks = [];
  for (let t = 0; t <= Math.max(duration, 1) + step; t += step) marks.push(t);
  return (
    <div className="relative h-6 border-b border-base-300 text-[10px] text-base-content/60" style={{ width }}>
      {marks.map((t) => (
        <div key={t} className="absolute top-0 h-full border-l border-base-300/70 pl-1" style={{ left: t * pxPerSec }}>{Number.isInteger(t) ? formatDuration(t) : ''}</div>
      ))}
    </div>
  );
}

/** Small "has extras" counters drawn on a video item. */
function ExtrasBadges({ item }) {
  const o = (item.overlays || []).length, m = (item.music || []).length, s = (item.sfx || []).length;
  if (!o && !m && !s) return null;
  return (
    <span className="ml-1 inline-flex items-center gap-1.5 rounded bg-black/30 px-1 align-middle">
      {o > 0 && <span className="inline-flex items-center gap-0.5" title={`${o} overlay${o === 1 ? '' : 's'}`}><Layers size={9} />{o}</span>}
      {m > 0 && <span className="inline-flex items-center gap-0.5" title={`${m} music item${m === 1 ? '' : 's'}`}><Music size={9} />{m}</span>}
      {s > 0 && <span className="inline-flex items-center gap-0.5" title={`${s} sound effect${s === 1 ? '' : 's'}`}><Volume2 size={9} />{s}</span>}
    </span>
  );
}

export default function Tracks({ comp, ctx, selected, onSelect, onChange, playhead, onSeek, pxPerSec, onDropAsset }) {
  const dragStart = useDrag();
  const [ghost, setGhost] = useState(null); // live drag feedback {kind,id,dx} or reorder index
  const [dropHint, setDropHint] = useState(null); // id of the item an audio file would attach to
  const { positions, duration } = timelinePositions(comp.video, comp.transitions);
  const totalWidth = Math.max(600, (duration + 10) * pxPerSec);
  const scrollRef = useRef(null);

  const timeFromEvent = (e) => {
    const rect = scrollRef.current.getBoundingClientRect();
    return Math.max(0, (e.clientX - rect.left + scrollRef.current.scrollLeft - LABEL_W) / pxPerSec);
  };
  const seekFromEvent = (e) => onSeek(Math.min(duration, timeFromEvent(e)));
  const itemAt = (t) => { for (let i = positions.length - 1; i >= 0; i -= 1) if (t >= positions[i].start && (t < positions[i].end || i === positions.length - 1)) return i; return -1; };

  // ---- video items: reorder by dragging, trim on the edges ----
  const videoDrag = (e, item, index) => dragStart(e, null, (dx) => setGhost({ kind: 'video', id: item.id, dx }), (dx, moved) => {
    setGhost(null);
    if (!moved) { onSelect({ kind: 'video', id: item.id }); return; }
    const centre = positions[index].start + positions[index].duration / 2 + dx / pxPerSec;
    let to = positions.findIndex((p) => centre < p.start + p.duration / 2);
    if (to < 0) to = positions.length - 1;
    onChange({ ...comp, video: (() => { const v = [...comp.video]; const [it] = v.splice(index, 1); v.splice(to, 0, it); return v; })() }, 'Reorder');
  });

  const trimVideo = (e, item, edge) => dragStart(e, null, (dx) => setGhost({ kind: 'trim', id: item.id, edge, dx }), (dx, moved) => {
    setGhost(null);
    if (!moved) return;
    const dt = dx / pxPerSec;
    const max = mediaDuration(item, ctx);
    const next = { ...item };
    if (edge === 'in') next.in = r3(Math.max(0, Math.min(item.out - 0.3, item.in + dt)));
    else next.out = r3(Math.min(max, Math.max(item.in + 0.3, item.out + dt)));
    onChange({ ...comp, video: comp.video.map((v) => (v.id === item.id ? next : v)) }, 'Trim');
  });

  const ghostShift = (kind, id) => (ghost && (ghost.kind === kind) && ghost.id === id ? ghost.dx : 0);
  const trimGhost = (id, edge) => (ghost && ghost.kind === 'trim' && ghost.id === id && ghost.edge === edge ? ghost.dx : 0);

  const isSel = (id) => selected?.kind === 'video' && selected.id === id;
  const clipTitle = (item) => item.label || (item.kind === 'clip' ? ctx.clips.find((c) => c.id === item.clip)?.title : item.kind === 'asset' ? ctx.assets.find((a) => a.id === item.asset)?.name : 'Source') || item.kind;

  // ---- dropping media: video goes on the track at that point, audio attaches to the clip under the cursor ----
  const parsePayload = (e) => { try { return JSON.parse(e.dataTransfer.getData('application/x-clipforge-asset') || 'null'); } catch { return null; } };
  const onDragOver = (e) => {
    if (!e.dataTransfer.types.includes('application/x-clipforge-asset')) return;
    e.preventDefault();
    const i = itemAt(timeFromEvent(e));
    setDropHint(i >= 0 ? comp.video[i].id : null);
  };
  const onDrop = (e) => {
    const payload = parsePayload(e);
    setDropHint(null);
    if (!payload) return;
    e.preventDefault();
    const at = timeFromEvent(e);
    const i = itemAt(at);
    onDropAsset(payload, at, i >= 0 ? comp.video[i].id : null);
  };

  return (
    <div ref={scrollRef} className="scrollbar-thin relative overflow-x-auto overflow-y-hidden rounded-box border border-base-300 bg-base-100 select-none" onClick={(e) => { if (e.target === e.currentTarget) onSelect(null); }}>
      <div style={{ width: totalWidth + LABEL_W }}>
        <div className="flex">
          <div className="sticky left-0 z-20 shrink-0 border-b border-r border-base-300 bg-base-200" style={{ width: LABEL_W }} />
          <div className="cursor-pointer" onPointerDown={(e) => { seekFromEvent(e); dragStart(e, null, (_dx, ev) => seekFromEvent(ev), () => {}); }}><Ruler duration={duration} pxPerSec={pxPerSec} width={totalWidth} /></div>
        </div>

        <div className="flex border-b border-base-300" style={{ height: 64 }} onDragOver={onDragOver} onDragLeave={() => setDropHint(null)} onDrop={onDrop}>
          <div className="sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r border-base-300 bg-base-200 px-2 text-xs font-medium" style={{ width: LABEL_W }}><Film size={12} />Video</div>
          <div className="relative" style={{ width: totalWidth }}>
            {comp.video.map((item, i) => {
              const p = positions[i];
              const left = p.start * pxPerSec + ghostShift('video', item.id) + trimGhost(item.id, 'in');
              const width = Math.max(8, p.duration * pxPerSec - trimGhost(item.id, 'in') + trimGhost(item.id, 'out'));
              const tr = i < comp.video.length - 1 ? comp.transitions.find((t) => t.afterItemId === item.id) : null;
              return (
                <div key={item.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    title={`${clipTitle(item)} · ${formatDuration(item.in, { ms: true })} → ${formatDuration(item.out, { ms: true })} · click to edit its overlays, music and sound effects`}
                    className={`absolute top-1 h-[54px] cursor-grab overflow-hidden rounded border text-left text-xs text-white ${KIND_STYLES[item.kind] || KIND_STYLES.clip} ${isSel(item.id) ? 'ring-2 ring-white' : ''} ${ghost?.id === item.id ? 'opacity-70' : ''} ${dropHint === item.id ? 'ring-2 ring-success' : ''}`}
                    style={{ left, width, zIndex: ghost?.id === item.id ? 30 : 10 }}
                    onPointerDown={(e) => videoDrag(e, item, i)}
                    onKeyDown={(e) => { if (e.key === 'Enter') onSelect({ kind: 'video', id: item.id }); }}
                  >
                    <div className="truncate px-2 pt-1 font-semibold">{i + 1}. {clipTitle(item)}</div>
                    <div className="truncate px-2 text-[10px] opacity-80">{p.duration.toFixed(1)}s{item.muted ? ' · muted' : ''}{item.layout && item.layout !== 'inherit' ? ` · ${item.layout}` : ''}<ExtrasBadges item={item} /></div>
                    <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-black/30 hover:bg-white/50" onPointerDown={(e) => trimVideo(e, item, 'in')} />
                    <div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-black/30 hover:bg-white/50" onPointerDown={(e) => trimVideo(e, item, 'out')} />
                  </div>
                  {i < comp.video.length - 1 && (
                    <button
                      type="button"
                      title={tr ? `${TRANSITION_INFO[tr.type]?.label} · ${clampTransition(tr.duration, item, comp.video[i + 1])}s` : 'Add a transition'}
                      className={`absolute top-[18px] z-20 flex h-5 w-5 -translate-x-1/2 items-center justify-center rounded-full border text-[10px] ${tr ? 'border-accent bg-accent text-accent-content' : 'border-base-300 bg-base-100 text-base-content/60 hover:bg-base-300'} ${selected?.kind === 'transition' && selected.id === item.id ? 'ring-2 ring-white' : ''}`}
                      style={{ left: p.end * pxPerSec - (tr ? (clampTransition(tr.duration, item, comp.video[i + 1]) * pxPerSec) / 2 : 0) }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); onSelect({ kind: 'transition', id: item.id }); }}
                    ><Shuffle size={10} /></button>
                  )}
                </div>
              );
            })}
            {comp.video.length === 0 && <div className="absolute inset-0 flex items-center px-3 text-xs text-base-content/50">Add clips or video files from the panel on the left, or drop a video file here.</div>}
          </div>
        </div>

        {/* playhead */}
        <div className="pointer-events-none absolute top-0 z-30 h-full w-px bg-error" style={{ left: LABEL_W + playhead * pxPerSec }}>
          <div className="-ml-[5px] h-0 w-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-error" />
        </div>
        <div className="pointer-events-none absolute top-0 z-20 h-full w-px bg-base-content/30" style={{ left: LABEL_W + duration * pxPerSec }} title="End" />
      </div>
      <div className="sr-only"><Scissors size={1} /></div>
    </div>
  );
}
