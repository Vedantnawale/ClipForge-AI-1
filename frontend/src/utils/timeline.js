/**
 * Mirror of backend/src/lib/timeline.js (positions, transition clamping) plus
 * the pure editing operations the timeline page applies to a composition.
 * Keep the maths in sync with the backend so the editor shows what renders.
 */
export const TRANSITION_TYPES = ['fade', 'dissolve', 'zoom', 'slideleft', 'slideright', 'slideup', 'slidedown', 'wipe', 'blur', 'flash', 'pixelize', 'circle'];
export const TRANSITION_INFO = {
  fade: { label: 'Fade out / in', description: 'Fades to black and back in.' },
  dissolve: { label: 'Cross dissolve', description: 'The two shots blend into each other.' },
  zoom: { label: 'Smooth zoom', description: 'Zooms into the outgoing shot and out of the incoming one while dissolving.' },
  slideleft: { label: 'Slide left', description: 'The next shot pushes in from the right.' },
  slideright: { label: 'Slide right', description: 'The next shot pushes in from the left.' },
  slideup: { label: 'Slide up', description: 'The next shot pushes in from the bottom.' },
  slidedown: { label: 'Slide down', description: 'The next shot pushes in from the top.' },
  wipe: { label: 'Wipe', description: 'A straight edge reveals the next shot.' },
  blur: { label: 'Blur', description: 'Blurs through to the next shot.' },
  flash: { label: 'Flash', description: 'A quick flash of white between the shots.' },
  pixelize: { label: 'Pixelize', description: 'The picture breaks into blocks and re-forms as the next shot.' },
  circle: { label: 'Circle', description: 'The next shot opens from the middle in a circle.' },
};
/**
 * How a picture-in-picture overlay can appear and disappear (mirror of the
 * backend's OVERLAY_EFFECTS): fade, zoom, or a slide from / to one side.
 */
export const OVERLAY_EFFECTS = ['none', 'fade', 'zoom', 'left', 'right', 'top', 'bottom'];
export const MAX_OVERLAY_EFFECT = 5;
export const OVERLAY_ZOOM_FROM = 0.3;
export const OVERLAY_EFFECT_LABEL = {
  in: { none: 'None', fade: 'Fade in', zoom: 'Zoom in', left: 'From left', right: 'From right', top: 'From top', bottom: 'From bottom' },
  out: { none: 'None', fade: 'Fade out', zoom: 'Zoom out', left: 'To left', right: 'To right', top: 'To top', bottom: 'To bottom' },
};

/** Punch-in zoom (mirror of the backend): ease time and the point of the frame it zooms towards. */
export const ZOOM_RAMP = 0.25;
export const ZOOM_ORIGIN = { x: 0.5, y: 0.4 };
export const MIN_KEEP = 0.08;

export const MIN_TRANSITION = 0.2;
export const MAX_TRANSITION = 3;

const r3 = (n) => Math.round(n * 1000) / 1000;
export const itemDuration = (item) => Math.max(0, (item.out ?? 0) - (item.in ?? 0));
export const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * Mirror of the backend: the parts of a video item that stay once its `cuts`
 * (cut-out pauses, in the seconds of the item's own file) are removed.
 */
export function keepRanges(item) {
  const a = item.in ?? 0, b = item.out ?? 0;
  const cuts = (item.cuts || []).map((c) => [Math.max(a, Number(c.start) || 0), Math.min(b, Number(c.end) || 0)]).filter(([s, e]) => e - s > 0.02).sort((x, y) => x[0] - y[0]);
  const out = [];
  let cur = a;
  for (const [s, e] of cuts) {
    if (s - cur > MIN_KEEP) out.push({ in: r3(cur), out: r3(s) });
    cur = Math.max(cur, e);
  }
  if (b - cur > MIN_KEEP) out.push({ in: r3(cur), out: r3(b) });
  return out.length ? out : [{ in: a, out: b }];
}
export const keptDuration = (item) => r3(keepRanges(item).reduce((n, r) => n + (r.out - r.in), 0));
/** A time counted from the item's start with the pauses still in → the time in the finished video. */
export function cutTime(item, t) {
  const abs = (item.in ?? 0) + Math.max(0, t);
  let acc = 0;
  for (const r of keepRanges(item)) {
    if (abs >= r.out) acc += r.out - r.in;
    else { acc += Math.max(0, abs - r.in); break; }
  }
  return r3(acc);
}
/** The cut (in file seconds) that covers file time `abs`, or null: playback jumps over it. */
export function cutAt(item, abs) {
  const ranges = keepRanges(item);
  if (ranges.some((r) => abs >= r.in && abs < r.out)) return null;
  const next = ranges.find((r) => r.in > abs);
  return { end: next ? next.in : item.out, last: !next };
}
/** Adds removed ranges to an item's cuts, merged and sorted (file seconds). */
export function mergeCuts(cuts, more) {
  const all = [...(cuts || []), ...(more || [])].filter((c) => c.end - c.start > 0.02).sort((x, y) => x.start - y.start);
  const out = [];
  for (const c of all) {
    const last = out[out.length - 1];
    if (last && c.start <= last.end + 0.02) last.end = r3(Math.max(last.end, c.end));
    else out.push({ start: r3(c.start), end: r3(c.end) });
  }
  return out;
}

/**
 * Stretches where nobody speaks, from the captions' word timings: the gaps of
 * at least `minGap` seconds between one spoken word and the next, inside
 * [start, end] (source seconds). A caption without word timings counts as
 * speech from its start to its end. The silence before the first word and
 * after the last one is left alone.
 */
export function speechGaps(captions, start, end, minGap = 0.6) {
  const spoken = (captions || []).flatMap((c) => (c.words?.length ? c.words : [c])).filter((w) => w.end > start && w.start < end && w.end > w.start).sort((a, b) => a.start - b.start);
  const out = [];
  let last = null;
  for (const w of spoken) {
    if (last !== null && w.start - last >= minGap) out.push({ start: r3(last), end: r3(w.start) });
    last = last === null ? w.end : Math.max(last, w.end);
  }
  return out;
}

/** How far the picture is zoomed in at `t` seconds from the clip's start (1 = not at all); same maths as the export. */
export function zoomAt(zooms, t, clipDur) {
  let z = 1;
  const clamp01 = (n) => Math.max(0, Math.min(1, n));
  for (const q of zooms || []) {
    const s = q.at || 0, d = Math.min(itemDuration(q), (clipDur ?? Infinity) - s);
    if (!(d > 0.1)) continue;
    const ramp = Math.min(ZOOM_RAMP, d / 2);
    z += Math.min(1, q.amount ?? 0.15) * clamp01((t - s) / ramp) * clamp01((s + d - t) / ramp);
  }
  return z;
}

/** A title's appear / disappear state `t` seconds after it started: like an overlay, but a slide travels one whole frame. */
export function textEffectAt(x, t, dur) {
  const { enter, exit } = overlayEffects(x, dur);
  const clamp01 = (n) => Math.max(0, Math.min(1, n));
  const pin = enter.duration ? clamp01(t / enter.duration) : 1;
  const pout = exit.duration ? clamp01((t - (dur - exit.duration)) / exit.duration) : 0;
  const off = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  let opacity = 1, scale = 1, dx = 0, dy = 0;
  if (enter.type === 'fade') opacity *= pin;
  if (exit.type === 'fade') opacity *= 1 - pout;
  if (enter.type === 'zoom') scale *= OVERLAY_ZOOM_FROM + (1 - OVERLAY_ZOOM_FROM) * pin;
  if (exit.type === 'zoom') scale *= 1 - (1 - OVERLAY_ZOOM_FROM) * pout;
  if (off[enter.type]) { dx += off[enter.type][0] * (1 - pin); dy += off[enter.type][1] * (1 - pin); }
  if (off[exit.type]) { dx += off[exit.type][0] * pout; dy += off[exit.type][1] * pout; }
  return { opacity, scale, dx, dy };
}

export function transitionAfter(transitions, id) {
  return (transitions || []).find((t) => t.afterItemId === id && TRANSITION_TYPES.includes(t.type)) || null;
}

export function clampTransition(duration, prevItem, nextItem) {
  const shorter = Math.min(itemDuration(prevItem), itemDuration(nextItem));
  const max = Math.min(MAX_TRANSITION, shorter / 2);
  return r3(Math.max(0, Math.min(Number(duration) || 0, max)));
}

/** Where every video item lands on the output timeline once transitions overlap the neighbours. */
export function timelinePositions(items, transitions = []) {
  const out = [];
  let cursor = 0;
  (items || []).forEach((item, i) => {
    const dur = itemDuration(item);
    const prev = i > 0 ? items[i - 1] : null;
    const tr = prev ? transitionAfter(transitions, prev.id) : null;
    const overlap = tr ? clampTransition(tr.duration, prev, item) : 0;
    if (overlap > 0) cursor -= overlap;
    const start = r3(Math.max(0, cursor));
    out.push({ id: item.id, start, end: r3(start + dur), duration: r3(dur), transitionIn: overlap > 0 ? { ...tr, duration: overlap } : null });
    cursor = start + dur;
  });
  return { positions: out, duration: r3(cursor) };
}

/** The video item under timeline time t and the time inside that item's media. */
export function videoItemAt(comp, t) {
  const { positions } = timelinePositions(comp.video, comp.transitions);
  for (let i = positions.length - 1; i >= 0; i -= 1) {
    const p = positions[i];
    if (t >= p.start && (t < p.end || i === positions.length - 1)) {
      const item = comp.video[i];
      return { item, index: i, position: p, mediaTime: item.in + Math.min(itemDuration(item), Math.max(0, t - p.start)) };
    }
  }
  return null;
}

/** The three kinds of things a video item carries, with the field each lives in. */
export const ATTACHMENT_KINDS = ['overlay', 'music', 'sfx'];
export const ATTACHMENT_FIELD = { overlay: 'overlays', music: 'music', sfx: 'sfx', text: 'texts', zoom: 'zooms' };
export const ATTACHMENT_LABEL = { overlay: 'Overlay', music: 'Music', sfx: 'Sound effect', text: 'Title', zoom: 'Zoom' };
/** Everything that gets a row on a clip's own timeline: the three file-based kinds plus titles and punch-in zooms. */
export const CLIP_ROW_KINDS = ['overlay', 'text', 'zoom', 'music', 'sfx'];
export const attachmentsOf = (item, kind) => item?.[ATTACHMENT_FIELD[kind]] || [];
export const withAttachments = (item) => ({ ...item, overlays: item.overlays || [], music: item.music || [], sfx: item.sfx || [], texts: item.texts || [], zooms: item.zooms || [], cuts: item.cuts || [] });

/**
 * Mirror of the backend: per-clip overlays / music / sfx (`at` = offset from
 * the clip's start) placed on the timeline with an absolute `start`, clamped
 * to the clip they belong to.
 */
export function placeAttachments(video, positions) {
  const overlays = [], audio = [];
  (video || []).forEach((v, i) => {
    const p = positions?.[i];
    if (!p) return;
    const place = (x) => {
      const at = Math.max(0, Math.min(p.duration, Number(x.at) || 0));
      const dur = Math.min(itemDuration(x), p.duration - at);
      if (!(dur > 0.05)) return null;
      return { ...x, itemId: v.id, at: r3(at), start: r3(p.start + at), out: r3((x.in ?? 0) + dur) };
    };
    for (const o of v.overlays || []) { const q = place(o); if (q) overlays.push(q); }
    for (const m of v.music || []) { const q = place(m); if (q) audio.push({ ...q, track: 'music' }); }
    for (const s of v.sfx || []) { const q = place(s); if (q) audio.push({ ...q, track: 'sfx' }); }
  });
  return { overlays, audio };
}

/** An overlay's appear / disappear effects with their lengths, never longer than half the overlay each (same rule as the backend). */
export function overlayEffects(o, dur) {
  const pick = (type, d) => {
    const t = OVERLAY_EFFECTS.includes(type) ? type : 'none';
    const len = Math.max(0, Math.min(Number(d) || 0, MAX_OVERLAY_EFFECT, dur / 2));
    return t === 'none' || len < 0.05 ? { type: 'none', duration: 0 } : { type: t, duration: len };
  };
  return { enter: pick(o.inEffect, o.inDuration ?? 0.5), exit: pick(o.outEffect, o.outDuration ?? 0.5) };
}

/**
 * Where an overlay is in its appear / disappear effects `t` seconds after it
 * started, for a shown length of `dur`: `opacity` and `scale` multipliers and
 * `dx` / `dy` offsets in fractions of the frame. Same maths as the FFmpeg
 * expressions in backend/src/lib/timeline.js, so the preview matches the export.
 */
export function overlayEffectAt(o, t, dur) {
  const { enter, exit } = overlayEffects(o, dur);
  const clamp01 = (n) => Math.max(0, Math.min(1, n));
  const pin = enter.duration ? clamp01(t / enter.duration) : 1;
  const pout = exit.duration ? clamp01((t - (dur - exit.duration)) / exit.duration) : 0;
  const b = o.box || { x: 0, y: 0, w: 1, h: 1 };
  const off = { left: [-(b.x + b.w), 0], right: [1 - b.x, 0], top: [0, -(b.y + b.h)], bottom: [0, 1 - b.y] };
  let opacity = 1, scale = 1, dx = 0, dy = 0;
  if (enter.type === 'fade') opacity *= pin;
  if (exit.type === 'fade') opacity *= 1 - pout;
  if (enter.type === 'zoom') scale *= OVERLAY_ZOOM_FROM + (1 - OVERLAY_ZOOM_FROM) * pin;
  if (exit.type === 'zoom') scale *= 1 - (1 - OVERLAY_ZOOM_FROM) * pout;
  if (off[enter.type]) { dx += off[enter.type][0] * (1 - pin); dy += off[enter.type][1] * (1 - pin); }
  if (off[exit.type]) { dx += off[exit.type][0] * pout; dy += off[exit.type][1] * pout; }
  return { opacity, scale, dx, dy };
}

/** Number of overlays and audio items (music + sfx) across all video items. */
export function attachmentCounts(comp) {
  let overlays = 0, audio = 0;
  for (const v of comp?.video || []) { overlays += (v.overlays || []).length; audio += (v.music || []).length + (v.sfx || []).length; }
  return { overlays, audio };
}

/** Replaces one attachment list of a video item. */
export function setAttachments(comp, itemId, kind, items) {
  return { ...comp, video: comp.video.map((v) => (v.id === itemId ? { ...v, [ATTACHMENT_FIELD[kind]]: items } : v)) };
}

/** Updates one attachment (`patch` merged in) of a video item. */
export function updateAttachment(comp, itemId, kind, id, patch) {
  const item = comp.video.find((v) => v.id === itemId);
  if (!item) return comp;
  return setAttachments(comp, itemId, kind, attachmentsOf(item, kind).map((x) => (x.id === id ? { ...x, ...patch } : x)));
}

export function removeAttachment(comp, itemId, kind, id) {
  const item = comp.video.find((v) => v.id === itemId);
  if (!item) return comp;
  return setAttachments(comp, itemId, kind, attachmentsOf(item, kind).filter((x) => x.id !== id));
}

/**
 * Splits the video item `id` at timeline time `at` into two items; transitions
 * after it move to the second half. Overlays / music / sfx stay with the half
 * they start in (the first half's are cut at the split; the second half's are
 * re-timed to the new clip start).
 */
export function splitVideoItem(comp, id, at) {
  const { positions } = timelinePositions(comp.video, comp.transitions);
  const i = comp.video.findIndex((v) => v.id === id);
  if (i < 0) return comp;
  const item = withAttachments(comp.video[i]), pos = positions[i];
  const offset = at - pos.start;
  if (offset < 0.3 || itemDuration(item) - offset < 0.3) return comp;
  const divide = (list) => {
    const first = [], second = [];
    for (const x of list) {
      const xAt = Number(x.at) || 0;
      if (xAt < offset) first.push({ ...x, out: r3(Math.min(x.out, x.in + (offset - xAt))) });
      else second.push({ ...x, at: r3(xAt - offset) });
    }
    return [first.filter((x) => itemDuration(x) > 0.05), second];
  };
  const [o1, o2] = divide(item.overlays), [m1, m2] = divide(item.music), [s1, s2] = divide(item.sfx), [t1, t2] = divide(item.texts), [z1, z2] = divide(item.zooms);
  // cut-out pauses are stored in file seconds, so each half simply keeps the ones inside its own range
  const first = { ...item, out: r3(item.in + offset), overlays: o1, music: m1, sfx: s1, texts: t1, zooms: z1 };
  const second = { ...item, id: newId(), in: r3(item.in + offset), overlays: o2, music: m2, sfx: s2, texts: t2, zooms: z2 };
  const video = [...comp.video.slice(0, i), first, second, ...comp.video.slice(i + 1)];
  const transitions = comp.transitions.map((t) => (t.afterItemId === id ? { ...t, afterItemId: second.id } : t));
  return { ...comp, video, transitions };
}

/** Splits an attachment of a video item at clip-relative time `atInClip` (seconds from the clip's start). */
export function splitAttachment(items, id, atInClip) {
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return items;
  const item = items[i];
  const offset = atInClip - (Number(item.at) || 0);
  if (offset < 0.3 || itemDuration(item) - offset < 0.3) return items;
  // the two halves meet at the cut, so nothing fades or moves there (overlays: no exit on the first half, no entrance on the second)
  const isOverlay = 'inEffect' in item || Boolean(item.box); // overlays and titles carry appear / disappear effects
  const first = { ...item, out: r3(item.in + offset), fadeOut: 0, ...(isOverlay ? { outEffect: 'none' } : {}) };
  const second = { ...item, id: newId(), in: r3(item.in + offset), at: r3((Number(item.at) || 0) + offset), fadeIn: 0, ...(isOverlay ? { inEffect: 'none' } : {}) };
  return [...items.slice(0, i), first, second, ...items.slice(i + 1)];
}

export function moveVideoItem(comp, id, toIndex) {
  const from = comp.video.findIndex((v) => v.id === id);
  if (from < 0) return comp;
  const video = [...comp.video];
  const [item] = video.splice(from, 1);
  video.splice(Math.max(0, Math.min(video.length, toIndex)), 0, item);
  return { ...comp, video };
}

export function removeVideoItem(comp, id) {
  const i = comp.video.findIndex((v) => v.id === id);
  if (i < 0) return comp;
  const prev = comp.video[i - 1];
  const video = comp.video.filter((v) => v.id !== id);
  // a transition that led into the removed item is dropped; one after it moves to the previous item
  let transitions = comp.transitions.filter((t) => t.afterItemId !== (prev ? prev.id : null));
  transitions = transitions.map((t) => (t.afterItemId === id && prev ? { ...t, afterItemId: prev.id } : t)).filter((t) => t.afterItemId !== id);
  return { ...comp, video, transitions };
}

export function setTransition(comp, afterItemId, patch) {
  const existing = comp.transitions.find((t) => t.afterItemId === afterItemId);
  if (patch === null) return { ...comp, transitions: comp.transitions.filter((t) => t.afterItemId !== afterItemId) };
  const next = { afterItemId, type: 'dissolve', duration: 0.5, ...(existing || {}), ...patch };
  return { ...comp, transitions: existing ? comp.transitions.map((t) => (t.afterItemId === afterItemId ? next : t)) : [...comp.transitions, next] };
}

/** Puts the same transition between every pair of video items. */
export function applyTransitionToAll(comp, type, duration) {
  const transitions = comp.video.slice(0, -1).map((v) => ({ afterItemId: v.id, type, duration }));
  return { ...comp, transitions };
}

/** The video item that owns timeline time `t` (for attaching things at the playhead): `{ item, index, position, offset }`. */
export function hostItemAt(comp, t) {
  const hit = videoItemAt(comp, t);
  if (!hit) return null;
  return { ...hit, offset: r3(Math.max(0, Math.min(hit.position.duration, t - hit.position.start))) };
}

/** Length of the media an item comes from (for trim limits). */
export function mediaDuration(item, { project, assets }) {
  // titles, zooms and still images have no file length of their own
  if (!item.kind && !item.asset) return 3600;
  if (item.asset && assets.find((a) => a.id === item.asset)?.kind === 'image') return 3600;
  if (item.kind === 'asset' || item.asset) return assets.find((a) => a.id === (item.asset || ''))?.duration ?? itemDuration(item);
  return project?.source?.duration ?? itemDuration(item);
}

const audioPatch = (a) => ({ id: a.id, asset: a.asset, at: a.at || 0, in: a.in, out: a.out, volume: a.volume ?? 1, fadeIn: a.fadeIn || 0, fadeOut: a.fadeOut || 0, muted: Boolean(a.muted), label: a.label || undefined });

/** Picks the fields the API accepts (drops ids/preview/version and such). */
export function toPatch(comp) {
  const strip = (x) => { const { ...rest } = x; return rest; };
  return {
    title: comp.title, aspectRatio: comp.aspectRatio, resolution: comp.resolution, format: comp.format,
    captionsEnabled: comp.captionsEnabled, captionStyle: comp.captionStyle,
    video: comp.video.map((v) => ({
      id: v.id, kind: v.kind, clip: v.clip || null, asset: v.asset || null, in: v.in, out: v.out, layout: v.layout || 'inherit', regions: v.regions || [], volume: v.volume ?? 1, muted: Boolean(v.muted), label: v.label || undefined,
      overlays: (v.overlays || []).map((o) => ({ id: o.id, asset: o.asset, at: o.at || 0, in: o.in, out: o.out, box: o.box, opacity: o.opacity ?? 1, volume: o.volume ?? 1, muted: o.muted ?? true, hideCaptions: Boolean(o.hideCaptions), inEffect: OVERLAY_EFFECTS.includes(o.inEffect) ? o.inEffect : 'none', inDuration: o.inDuration ?? 0.5, outEffect: OVERLAY_EFFECTS.includes(o.outEffect) ? o.outEffect : 'none', outDuration: o.outDuration ?? 0.5, label: o.label || undefined })),
      music: (v.music || []).map(audioPatch),
      sfx: (v.sfx || []).map(audioPatch),
      texts: (v.texts || []).filter((t) => String(t.text || '').trim()).map((t) => ({ id: t.id, text: String(t.text).slice(0, 300), at: t.at || 0, in: 0, out: r3(itemDuration(t)), x: t.x ?? 0.5, y: t.y ?? 0.2, size: t.size ?? 0.06, color: t.color || '#FFFFFF', background: t.background !== false, bgColor: t.bgColor || '#000000', bold: t.bold !== false, font: t.font || undefined, inEffect: OVERLAY_EFFECTS.includes(t.inEffect) ? t.inEffect : 'none', inDuration: t.inDuration ?? 0.5, outEffect: OVERLAY_EFFECTS.includes(t.outEffect) ? t.outEffect : 'none', outDuration: t.outDuration ?? 0.5 })),
      zooms: (v.zooms || []).map((z) => ({ id: z.id, at: z.at || 0, in: 0, out: r3(itemDuration(z)), amount: z.amount ?? 0.15 })),
      cuts: (v.cuts || []).map((c) => ({ start: c.start, end: c.end })),
    })),
    overlays: [],
    audio: [],
    transitions: comp.transitions.map((t) => strip({ afterItemId: t.afterItemId, type: t.type, duration: t.duration })),
    fadeIn: comp.fadeIn || 0, fadeOut: comp.fadeOut || 0,
    progressBar: { enabled: Boolean(comp.progressBar?.enabled), color: comp.progressBar?.color || '#FFD400', position: comp.progressBar?.position === 'top' ? 'top' : 'bottom', height: comp.progressBar?.height ?? 0.004 },
    audioFx: { ducking: Boolean(comp.audioFx?.ducking), duckAmount: comp.audioFx?.duckAmount ?? 0.6, normalize: Boolean(comp.audioFx?.normalize), denoise: Boolean(comp.audioFx?.denoise) },
    look: { enabled: Boolean(comp.look?.enabled), amount: comp.look?.amount ?? 0.6, faceLight: comp.look?.faceLight ?? 0.6, lightX: comp.look?.lightX ?? 0.5, lightY: comp.look?.lightY ?? 0.36 },
    // the reel theme (a clip's own timeline gets it from the clip's settings; a project timeline sets it itself)
    ...(comp.theme !== undefined ? { theme: comp.theme || null } : {}),
  };
}

/** Mirror of the backend: a clip-owned timeline that adds anything beyond the clip itself. */
export function isExtended(comp) {
  if (!comp) return false;
  const own = comp.clip || null;
  const extraVideo = comp.video.some((v) => !(v.kind === 'clip' && own && v.clip === own)) || comp.video.length !== 1;
  const counts = attachmentCounts(comp);
  const more = comp.video.some((v) => (v.texts || []).length || (v.zooms || []).length || (v.cuts || []).length) || Boolean(comp.progressBar?.enabled) || Boolean(comp.audioFx?.normalize || comp.audioFx?.denoise) || Boolean(comp.look?.enabled);
  return extraVideo || more || counts.overlays > 0 || counts.audio > 0 || comp.transitions.length > 0 || (comp.fadeIn || 0) > 0 || (comp.fadeOut || 0) > 0;
}
