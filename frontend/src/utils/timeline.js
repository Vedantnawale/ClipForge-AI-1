/**
 * Mirror of backend/src/lib/timeline.js (positions, transition clamping) plus
 * the pure editing operations the timeline page applies to a composition.
 * Keep the maths in sync with the backend so the editor shows what renders.
 */
export const TRANSITION_TYPES = ['fade', 'dissolve', 'zoom', 'slideleft', 'slideright', 'slideup', 'slidedown', 'wipe', 'blur'];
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
};
export const MIN_TRANSITION = 0.2;
export const MAX_TRANSITION = 3;

const r3 = (n) => Math.round(n * 1000) / 1000;
export const itemDuration = (item) => Math.max(0, (item.out ?? 0) - (item.in ?? 0));
export const newId = () => Math.random().toString(36).slice(2, 10);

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
export const ATTACHMENT_FIELD = { overlay: 'overlays', music: 'music', sfx: 'sfx' };
export const ATTACHMENT_LABEL = { overlay: 'Overlay', music: 'Music', sfx: 'Sound effect' };
export const attachmentsOf = (item, kind) => item?.[ATTACHMENT_FIELD[kind]] || [];
export const withAttachments = (item) => ({ ...item, overlays: item.overlays || [], music: item.music || [], sfx: item.sfx || [] });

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
  const [o1, o2] = divide(item.overlays), [m1, m2] = divide(item.music), [s1, s2] = divide(item.sfx);
  const first = { ...item, out: r3(item.in + offset), overlays: o1, music: m1, sfx: s1 };
  const second = { ...item, id: newId(), in: r3(item.in + offset), overlays: o2, music: m2, sfx: s2 };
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
  const first = { ...item, out: r3(item.in + offset), fadeOut: 0 };
  const second = { ...item, id: newId(), in: r3(item.in + offset), at: r3((Number(item.at) || 0) + offset), fadeIn: 0 };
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
      overlays: (v.overlays || []).map((o) => ({ id: o.id, asset: o.asset, at: o.at || 0, in: o.in, out: o.out, box: o.box, opacity: o.opacity ?? 1, volume: o.volume ?? 1, muted: o.muted ?? true, hideCaptions: Boolean(o.hideCaptions), label: o.label || undefined })),
      music: (v.music || []).map(audioPatch),
      sfx: (v.sfx || []).map(audioPatch),
    })),
    overlays: [],
    audio: [],
    transitions: comp.transitions.map((t) => strip({ afterItemId: t.afterItemId, type: t.type, duration: t.duration })),
    fadeIn: comp.fadeIn || 0, fadeOut: comp.fadeOut || 0,
  };
}

/** Mirror of the backend: a clip-owned timeline that adds anything beyond the clip itself. */
export function isExtended(comp) {
  if (!comp) return false;
  const own = comp.clip || null;
  const extraVideo = comp.video.some((v) => !(v.kind === 'clip' && own && v.clip === own)) || comp.video.length !== 1;
  const counts = attachmentCounts(comp);
  return extraVideo || counts.overlays > 0 || counts.audio > 0 || comp.transitions.length > 0 || (comp.fadeIn || 0) > 0 || (comp.fadeOut || 0) > 0;
}
