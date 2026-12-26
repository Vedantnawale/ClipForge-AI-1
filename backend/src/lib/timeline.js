import { ProcessingError } from './errors.js';
import { framedChain, encodingArgs, keyframeExpr, lookFilters, subtitlesFilter } from './ffmpeg.js';
import { themePicture, themeFinish } from './themeFilters.js';

/**
 * Timeline (composition) rendering: one FFmpeg command for the whole edit.
 *
 *   video track   items in order; each is trimmed from its own input, framed
 *                 (same layout maths / smart-framing segments as clip exports),
 *                 normalised to the output size, 30 fps, yuv420p, and joined
 *                 with xfade (transition) or concat (no transition)
 *   overlays      picture-in-picture video assets composited at a time
 *   audio tracks  music / sound effects placed at a time, with volume and fades,
 *                 mixed under the video audio (amix normalize=0 keeps levels)
 *   fade in/out   on the finished video and audio
 *
 * Pure functions: no I/O, unit-tested. Times are seconds; `in`/`out` are
 * positions inside the item's own file, `start` is a position on the timeline.
 */

export const TRANSITION_TYPES = ['fade', 'dissolve', 'zoom', 'slideleft', 'slideright', 'slideup', 'slidedown', 'wipe', 'blur', 'flash', 'pixelize', 'circle'];

export const TRANSITION_INFO = {
  fade: { label: 'Fade out / in', description: 'Fades to black and back in.', xfade: 'fadeblack' },
  dissolve: { label: 'Cross dissolve', description: 'The two shots blend into each other.', xfade: 'dissolve' },
  zoom: { label: 'Smooth zoom', description: 'Zooms into the outgoing shot and out of the incoming one while dissolving.', xfade: 'dissolve', zoom: true },
  slideleft: { label: 'Slide left', description: 'The next shot pushes in from the right.', xfade: 'slideleft' },
  slideright: { label: 'Slide right', description: 'The next shot pushes in from the left.', xfade: 'slideright' },
  slideup: { label: 'Slide up', description: 'The next shot pushes in from the bottom.', xfade: 'slideup' },
  slidedown: { label: 'Slide down', description: 'The next shot pushes in from the top.', xfade: 'slidedown' },
  wipe: { label: 'Wipe', description: 'A straight edge reveals the next shot.', xfade: 'wipeleft' },
  blur: { label: 'Blur', description: 'Blurs through to the next shot.', xfade: 'hblur' },
  flash: { label: 'Flash', description: 'Flashes to white and back.', xfade: 'fadewhite' },
  pixelize: { label: 'Pixelize', description: 'Breaks into blocks and reforms as the next shot.', xfade: 'pixelize' },
  circle: { label: 'Circle open', description: 'The next shot opens from the centre in a circle.', xfade: 'circleopen' },
};

/**
 * How a picture-in-picture overlay can appear and disappear: `fade`, `zoom`
 * (grows from / shrinks to a small box) or a slide from / to one side of the
 * frame (`left`, `right`, `top`, `bottom`). Mirrored in the frontend
 * (utils/timeline.js) so the editor preview moves the same way.
 */
export const OVERLAY_EFFECTS = ['none', 'fade', 'zoom', 'left', 'right', 'top', 'bottom'];
export const MAX_OVERLAY_EFFECT = 5;
/** Scale an overlay starts from (zoom in) or ends at (zoom out). */
export const OVERLAY_ZOOM_FROM = 0.3;

/** Punch-in zoom: seconds it takes to ease in and out, and the point of the frame it zooms towards (fractions; a little above the middle, where faces usually are). */
export const ZOOM_RAMP = 0.25;
export const ZOOM_ORIGIN = { x: 0.5, y: 0.4 };
/** Kept parts shorter than this are dropped when pauses are cut out of a clip. */
export const MIN_KEEP = 0.08;

export const MIN_TRANSITION = 0.2;
export const MAX_TRANSITION = 3;

const r3 = (n) => Math.round(n * 1000) / 1000;
const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(3));
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export const itemDuration = (item) => Math.max(0, (item.out ?? 0) - (item.in ?? 0));

/**
 * The parts of a video item that stay once its `cuts` (removed ranges, in the
 * seconds of the item's own file) are taken out: [{ in, out }] in order. An
 * item without cuts is one part.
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

/** Length of a video item once its cuts are removed. */
export const keptDuration = (item) => r3(keepRanges(item).reduce((n, r) => n + (r.out - r.in), 0));

/** Turns a time counted from the item's start with the cuts still in (what the editor shows) into the time in the output, where the cuts are gone. */
export function cutTime(item, t) {
  const abs = (item.in ?? 0) + Math.max(0, t);
  let acc = 0;
  for (const r of keepRanges(item)) {
    if (abs >= r.out) acc += r.out - r.in;
    else { acc += Math.max(0, abs - r.in); break; }
  }
  return r3(acc);
}

/** The transition after item `id`, or null. */
export function transitionAfter(transitions, id) {
  return (transitions || []).find((t) => t.afterItemId === id && TRANSITION_TYPES.includes(t.type)) || null;
}

/**
 * Transition durations can never exceed half of the shorter neighbour (xfade
 * and acrossfade need that much overlap on both sides).
 */
export function clampTransition(duration, prevItem, nextItem) {
  const shorter = Math.min(itemDuration(prevItem), itemDuration(nextItem));
  const max = Math.min(MAX_TRANSITION, shorter / 2);
  return r3(Math.max(0, Math.min(Number(duration) || 0, max)));
}

/**
 * Where every video item lands on the output timeline once transitions overlap
 * the neighbours. Returns [{ id, start, end, duration, transitionIn, transitionOut }]
 * and the total duration.
 */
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
    out.push({ id: item.id, start, end: r3(start + dur), duration: r3(dur), transitionIn: overlap > 0 ? { ...tr, duration: overlap } : null, transitionOut: null });
    if (out.length > 1 && overlap > 0) out[out.length - 2].transitionOut = { ...tr, duration: overlap };
    cursor = start + dur;
  });
  return { positions: out, duration: r3(cursor) };
}

export const timelineDuration = (items, transitions) => timelinePositions(items, transitions).duration;

/**
 * Overlays, music and sound effects belong to a video item and carry times
 * relative to it: `at` is the offset from the item's start, `in`/`out` the
 * range inside their own file. This turns them into timeline-absolute
 * placements (`start`) for the renderer, clamped so nothing runs past the end
 * of its own clip; an attachment that would start after the clip ends is
 * dropped. Returns `{ overlays, audio }` where each entry keeps its fields
 * plus `itemId` and, for audio, `track` ('music' | 'sfx').
 */
export function placeAttachments(video, positions) {
  const overlays = [], audio = [], texts = [], zooms = [];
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
    for (const t of v.texts || []) { const q = place(t); if (q) texts.push(q); }
    for (const z of v.zooms || []) { const q = place(z); if (q) zooms.push(q); }
  });
  return { overlays, audio, texts, zooms };
}

/**
 * Moves overlays / audio from the old separate tracks (timeline-absolute
 * `start`) onto the video item that was playing at that time. Items with no
 * video item to live on are dropped. Pure: returns the new `video` array and
 * how many entries were moved.
 */
export function attachLegacyTracks(video, transitions, overlays = [], audioTracks = []) {
  const items = (video || []).map((v) => ({ ...v, overlays: [...(v.overlays || [])], music: [...(v.music || [])], sfx: [...(v.sfx || [])] }));
  if (!items.length) return { video: items, moved: 0 };
  const { positions } = timelinePositions(items, transitions);
  const hostFor = (start) => {
    let idx = positions.findIndex((p) => start >= p.start && start < p.end);
    if (idx < 0) idx = start >= positions[positions.length - 1].end ? positions.length - 1 : 0;
    return idx;
  };
  let moved = 0;
  const strip = ({ start, ...rest }, at) => ({ ...rest, at: r3(Math.max(0, at)) });
  for (const o of overlays) { const i = hostFor(o.start || 0); items[i].overlays.push(strip(o, (o.start || 0) - positions[i].start)); moved += 1; }
  for (const t of audioTracks) {
    const key = t.id === 'sfx' || /sound|sfx|effect/i.test(t.name || '') ? 'sfx' : 'music';
    for (const a of t.items || []) { const i = hostFor(a.start || 0); items[i][key].push(strip(a, (a.start || 0) - positions[i].start)); moved += 1; }
  }
  return { video: items, moved };
}

const AFMT = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

/** Normalises an item's audio (or makes silence of `duration` when it has none / is muted). */
function audioSource(item, label, { volume = 1 } = {}) {
  const dur = itemDuration(item);
  if (item.muted || !item.hasAudio || volume <= 0) return `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${fmt(dur)},asetpts=PTS-STARTPTS${label}`;
  const chain = [`[${item.inputIndex}:a]atrim=0:${fmt(dur)}`, 'asetpts=PTS-STARTPTS', AFMT];
  if (Math.abs(volume - 1) > 0.001) chain.push(`volume=${fmt(Math.max(0, Math.min(3, volume)))}`);
  return `${chain.join(',')}${label}`;
}

/** Zoom factor expression: 1 → 1+amount over `d` seconds starting at `from`, or the reverse. */
function zoomExpr(from, d, amount, outward) {
  const p = `clip((t-${fmt(from)})/${fmt(d)},0,1)`;
  return outward ? `(1+${fmt(amount)}*(1-${p}))` : `(1+${fmt(amount)}*${p})`;
}

/** An overlay's appear / disappear effects with their lengths, never longer than half the overlay each. */
export function overlayEffects(o, dur) {
  const pick = (type, d) => {
    const t = OVERLAY_EFFECTS.includes(type) ? type : 'none';
    const len = Math.max(0, Math.min(Number(d) || 0, MAX_OVERLAY_EFFECT, dur / 2));
    return t === 'none' || len < 0.05 ? { type: 'none', duration: 0 } : { type: t, duration: len };
  };
  return { enter: pick(o.inEffect, o.inDuration ?? 0.5), exit: pick(o.outEffect, o.outDuration ?? 0.5) };
}

/**
 * FFmpeg pieces for an overlay's appear / disappear effects: extra filters for
 * the overlay's own chain (alpha fades, a per-frame scale for zoom) and the
 * `x:y` position of the overlay filter (expressions in `t` when it slides or
 * zooms, plain numbers otherwise). `pin` runs 0 → 1 while it appears, `pout`
 * 0 → 1 while it disappears.
 */
export function overlayEffectFilters(o, { start, dur, ox, oy, ow, oh, W, H, wholeFrame = false }) {
  const { enter, exit } = overlayEffects(o, dur);
  const end = start + dur;
  const pin = enter.duration ? `min(1,max(0,(t-${fmt(start)})/${fmt(enter.duration)}))` : '1';
  const pout = exit.duration ? `min(1,max(0,(t-${fmt(end - exit.duration)})/${fmt(exit.duration)}))` : '0';
  const chain = [];
  if (enter.type === 'fade') chain.push(`fade=t=in:st=${fmt(start)}:d=${fmt(enter.duration)}:alpha=1`);
  if (exit.type === 'fade') chain.push(`fade=t=out:st=${fmt(end - exit.duration)}:d=${fmt(exit.duration)}:alpha=1`);
  const zoomIn = enter.type === 'zoom', zoomOut = exit.type === 'zoom';
  if (zoomIn || zoomOut) {
    const z = [zoomIn ? `(${OVERLAY_ZOOM_FROM}+${fmt(1 - OVERLAY_ZOOM_FROM)}*${pin})` : null, zoomOut ? `(1-${fmt(1 - OVERLAY_ZOOM_FROM)}*${pout})` : null].filter(Boolean).join('*');
    chain.push(`scale=w='max(2,${ow}*${z})':h='max(2,${oh}*${z})':eval=frame`);
  }
  // distance to push the box fully off each side of the frame
  // (a title drawn as an image slides one whole frame instead, the way the other titles do)
  const off = wholeFrame ? { left: [-W, 0], right: [W, 0], top: [0, -H], bottom: [0, H] } : { left: [-(ox + ow), 0], right: [W - ox, 0], top: [0, -(oy + oh)], bottom: [0, H - oy] };
  const xs = [String(ox)], ys = [String(oy)];
  if (zoomIn || zoomOut) { xs.push(`(${ow}-w)/2`); ys.push(`(${oh}-h)/2`); } // a zooming overlay stays centred on its box
  if (off[enter.type]) { const [dx, dy] = off[enter.type]; if (dx) xs.push(`(${dx})*(1-${pin})`); if (dy) ys.push(`(${dy})*(1-${pin})`); }
  if (off[exit.type]) { const [dx, dy] = off[exit.type]; if (dx) xs.push(`(${dx})*${pout}`); if (dy) ys.push(`(${dy})*${pout}`); }
  const expr = (list) => (list.length === 1 ? list[0] : `'${list.join('+')}'`);
  return { chain, position: `${expr(xs)}:${expr(ys)}`, enter, exit };
}

/**
 * Builds the FFmpeg arguments for a composition.
 * @param {object} p
 * @param {Array<{id,inputIndex,in,out,hasAudio,volume,muted,layout,segments}>} p.items video track, in order
 * @param {Array<{afterItemId,type,duration}>} p.transitions
 * @param {Array<{inputIndex,in,out,start,box:{x,y,w,h},opacity,hasAudio,muted,volume,inEffect,inDuration,outEffect,outDuration}>} p.overlays
 * @param {Array<{inputIndex,in,out,start,volume,fadeIn,fadeOut,muted,hasAudio}>} p.audio flattened music / sfx items
 * @param {Array<{start,in,out,amount}>} p.zooms punch-in zooms on the joined video (timeline seconds)
 * @param {{enabled,color,position,height}} p.progressBar a bar that fills across the frame as the video plays
 * @param {{ducking,duckAmount,normalize,denoise}} p.audioFx music ducks under the voice, loudness is evened out, hiss is reduced
 * @param {string[]} p.inputs file paths, index = inputIndex (each item has its own input; seeks are done with -ss on the input)
 * @param {{ss:number,t:number}[]} p.inputRanges per input seek + length (seconds)
 */
export function buildCompositionArgs({ output, width, height, fps = 30, items, transitions = [], overlays = [], audio = [], zooms = [], progressBar = null, audioFx = null, look = null, theme = null, assBackPath = null, fontsDir = null, inputs, inputRanges, fadeIn = 0, fadeOut = 0, assPath, format = 'mp4', fast = false, preset = 'veryfast', crf = 23 }) {
  if (!items?.length) throw new ProcessingError('The timeline has no video items', { code: 'EMPTY_TIMELINE' });
  if (!(width > 0 && height > 0)) throw new ProcessingError('Output size unknown', { code: 'BAD_SIZE' });
  const W = even(width), H = even(height);
  const { positions, duration: total } = timelinePositions(items, transitions);
  const parts = [];

  // --- video items: trim (input is already seeked), frame, normalise ---
  items.forEach((item, i) => {
    const dur = itemDuration(item);
    const tag = `i${i}`;
    parts.push(`[${item.inputIndex}:v]trim=0:${fmt(dur)},setpts=PTS-STARTPTS[${tag}t]`);
    parts.push(...framedChain(`[${tag}t]`, `[${tag}f]`, tag, { layout: item.layout, segments: item.segments, duration: dur }));
    const norm = [`scale=${W}:${H}:flags=bicubic`, `fps=${fps}`, 'format=yuv420p', 'setsar=1', 'settb=AVTB'];
    // Smooth zoom: zoom into the tail of the outgoing item and out of the head of the incoming one (xfade dissolve blends them).
    const pos = positions[i];
    const zoomParts = [];
    if (pos.transitionOut?.type === 'zoom') { const d = pos.transitionOut.duration; zoomParts.push(`scale=w='iw*${zoomExpr(dur - d, d, 0.18, false)}':h='ih*${zoomExpr(dur - d, d, 0.18, false)}':eval=frame`, `crop=${W}:${H}`); }
    if (pos.transitionIn?.type === 'zoom') { const d = pos.transitionIn.duration; zoomParts.push(`scale=w='iw*${zoomExpr(0, d, 0.18, true)}':h='ih*${zoomExpr(0, d, 0.18, true)}':eval=frame`, `crop=${W}:${H}`); }
    parts.push(`[${tag}f]${[...norm, ...zoomParts].join(',')}[v${i}]`);
    parts.push(audioSource(item, `[a${i}]`, { volume: item.volume ?? 1 }));
  });

  // --- join the sequence with xfade / acrossfade or concat ---
  let vcur = '[v0]', acur = '[a0]';
  let curDur = itemDuration(items[0]);
  for (let i = 1; i < items.length; i += 1) {
    const tr = positions[i].transitionIn;
    const dur = itemDuration(items[i]);
    const vn = `[vj${i}]`, an = `[aj${i}]`;
    if (tr && tr.duration > 0) {
      const info = TRANSITION_INFO[tr.type];
      parts.push(`${vcur}[v${i}]xfade=transition=${info.xfade}:duration=${fmt(tr.duration)}:offset=${fmt(Math.max(0, curDur - tr.duration))}${vn}`);
      parts.push(`${acur}[a${i}]acrossfade=d=${fmt(tr.duration)}:c1=tri:c2=tri${an}`);
      curDur = curDur + dur - tr.duration;
    } else {
      parts.push(`${vcur}[v${i}]concat=n=2:v=1:a=0${vn}`);
      parts.push(`${acur}[a${i}]concat=n=2:v=0:a=1${an}`);
      curDur += dur;
    }
    vcur = vn; acur = an;
  }

  // --- punch-in zooms: the joined picture eases in towards ZOOM_ORIGIN and back out (overlays and captions are added after, so they stay put) ---
  const punches = (zooms || []).filter((z) => itemDuration(z) > 0.1 && z.amount > 0 && z.start < total);
  if (punches.length) {
    const z = `(1+${punches.map((q) => {
      const d = Math.min(itemDuration(q), total - q.start), ramp = Math.min(ZOOM_RAMP, d / 2);
      return `${fmt(Math.min(1, q.amount))}*clip((t-${fmt(q.start)})/${fmt(ramp)},0,1)*clip((${fmt(q.start + d)}-t)/${fmt(ramp)},0,1)`;
    }).join('+')})`;
    // the crop is placed from the zoom itself (its own `iw` stays the size the filter started with, which would pin the zoom to the top-left corner)
    parts.push(`${vcur}scale=w='iw*${z}':h='ih*${z}':eval=frame,crop=${W}:${H}:x='${W}*(${z}-1)*${ZOOM_ORIGIN.x}':y='${H}*(${z}-1)*${ZOOM_ORIGIN.y}'[vz]`);
    vcur = '[vz]';
  }

  // --- studio look: on the framed picture only, so overlays, titles and captions keep their own colours ---
  const lookChain = lookFilters(look, W, H);
  if (lookChain.length) { parts.push(`${vcur}${lookChain.join(',')}[vlook]`); vcur = '[vlook]'; }

  // --- reel theme, picture stage: zoom / shake, grade, glow, vignette and the picture card of a card scene ---
  const pic = themePicture({ theme, W, H, fps, duration: total, inLabel: vcur, assBackPath, fontsDir });
  parts.push(...pic.parts);
  vcur = pic.out;

  // --- overlays (picture in picture) ---
  const mixInputs = [];
  const musicInputs = [];
  overlays.forEach((o, k) => {
    const dur = itemDuration(o);
    if (!(dur > 0)) return;
    // `px` is an exact place in pixels (a title drawn as an image: it may be small or hang over an edge)
    const ow = o.px ? even(o.px.w) : even(W * Math.max(0.05, Math.min(1, o.box?.w ?? 1))), oh = o.px ? even(o.px.h) : even(H * Math.max(0.05, Math.min(1, o.box?.h ?? 1)));
    const ox = o.px ? Math.round(o.px.x) : Math.round(W * Math.max(0, Math.min(1, o.box?.x ?? 0))), oy = o.px ? Math.round(o.px.y) : Math.round(H * Math.max(0, Math.min(1, o.box?.y ?? 0)));
    const opacity = Math.max(0, Math.min(1, o.opacity ?? 1));
    const chain = [`[${o.inputIndex}:v]trim=0:${fmt(dur)}`, `setpts=PTS-STARTPTS+${fmt(o.start)}/TB`, `scale=${ow}:${oh}:flags=bicubic`, `fps=${fps}`, 'format=yuva420p'];
    const fx = overlayEffectFilters(o, { start: o.start, dur, ox, oy, ow, oh, W, H, wholeFrame: Boolean(o.px) });
    chain.push(...fx.chain);
    if (opacity < 0.999) chain.push(`colorchannelmixer=aa=${fmt(opacity)}`);
    parts.push(`${chain.join(',')}[o${k}]`);
    const next = `[vo${k}]`;
    parts.push(`${vcur}[o${k}]overlay=${fx.position}:eof_action=pass:enable='between(t,${fmt(o.start)},${fmt(o.start + dur)})'${next}`);
    vcur = next;
    if (!o.muted && o.hasAudio && (o.volume ?? 1) > 0) {
      const ms = Math.round(o.start * 1000);
      parts.push(`[${o.inputIndex}:a]atrim=0:${fmt(dur)},asetpts=PTS-STARTPTS,${AFMT},volume=${fmt(o.volume ?? 1)},adelay=${ms}|${ms}[oa${k}]`);
      mixInputs.push(`[oa${k}]`);
    }
  });

  // --- music / sound effects ---
  audio.forEach((m, k) => {
    const dur = itemDuration(m);
    if (!(dur > 0) || m.muted || !m.hasAudio || (m.volume ?? 1) <= 0) return;
    const chain = [`[${m.inputIndex}:a]atrim=0:${fmt(dur)}`, 'asetpts=PTS-STARTPTS', AFMT, `volume=${fmt(Math.max(0, Math.min(3, m.volume ?? 1)))}`];
    const fi = Math.min(m.fadeIn || 0, dur / 2), fo = Math.min(m.fadeOut || 0, dur / 2);
    if (fi > 0) chain.push(`afade=t=in:st=0:d=${fmt(fi)}`);
    if (fo > 0) chain.push(`afade=t=out:st=${fmt(dur - fo)}:d=${fmt(fo)}`);
    const ms = Math.round(m.start * 1000);
    chain.push(`adelay=${ms}|${ms}`);
    parts.push(`${chain.join(',')}[m${k}]`);
    (m.track === 'music' ? musicInputs : mixInputs).push(`[m${k}]`);
  });

  // --- progress bar: a strip that slides in from the left until it fills the width at the end ---
  if (progressBar?.enabled) {
    const bh = even(Math.max(4, H * Math.max(0.004, Math.min(0.05, progressBar.height ?? 0.004))));
    const colour = /^#[0-9a-fA-F]{6}$/.test(progressBar.color || '') ? progressBar.color.slice(1) : 'FFD400';
    parts.push(`color=c=0x${colour}:s=${W}x${bh}:r=${fps}:d=${fmt(total)}[pb]`);
    parts.push(`${vcur}[pb]overlay=x='-w+w*t/${fmt(total)}':y=${progressBar.position === 'top' ? 0 : H - bh}:eof_action=pass[vpb]`);
    vcur = '[vpb]';
  }

  // --- reel theme, finishing stage: light leak, grain, cinema bars, opening / ending ---
  const fin = themeFinish({ theme, W, H, fps, duration: total, inLabel: vcur });
  parts.push(...fin.parts);
  vcur = fin.out;

  // --- final mix + fades + captions ---
  const fx = audioFx || {};
  let voice = acur;
  // hiss / hum reduction on the spoken audio only (music stays as it is)
  if (fx.denoise) { parts.push(`${voice}highpass=f=80,afftdn=nf=-25[aden]`); voice = '[aden]'; }
  // ducking: the music is turned down by a compressor that listens to the voice
  if (fx.ducking && musicInputs.length) {
    parts.push(`${voice}asplit=2[avoice][akey]`);
    voice = '[avoice]';
    let music = musicInputs[0];
    if (musicInputs.length > 1) { parts.push(`${musicInputs.join('')}amix=inputs=${musicInputs.length}:normalize=0:duration=longest:dropout_transition=0[amusic]`); music = '[amusic]'; }
    const ratio = 2 + 18 * Math.max(0, Math.min(1, fx.duckAmount ?? 0.6));
    parts.push(`${music}[akey]sidechaincompress=threshold=0.03:ratio=${fmt(ratio)}:attack=20:release=400[aduck]`);
    mixInputs.push('[aduck]');
  } else mixInputs.push(...musicInputs);
  let aout = voice;
  if (mixInputs.length) {
    parts.push(`${voice}${mixInputs.join('')}amix=inputs=${mixInputs.length + 1}:normalize=0:duration=first:dropout_transition=0[amix]`);
    aout = '[amix]';
  }
  const fi = Math.max(0, Math.min(fadeIn, total / 2)), fo = Math.max(0, Math.min(fadeOut, total / 2));
  const vpost = [];
  const apost = [];
  if (fi > 0) { vpost.push(`fade=t=in:st=0:d=${fmt(fi)}`); apost.push(`afade=t=in:st=0:d=${fmt(fi)}`); }
  if (fo > 0) { vpost.push(`fade=t=out:st=${fmt(total - fo)}:d=${fmt(fo)}`); apost.push(`afade=t=out:st=${fmt(total - fo)}:d=${fmt(fo)}`); }
  if (assPath) vpost.push(subtitlesFilter(assPath, fontsDir));
  vpost.push('format=yuv420p');
  parts.push(`${vcur}${vpost.join(',')}[vout]`);
  // even loudness for every export (-14 LUFS, the level the short-video platforms play at); loudnorm works at 192 kHz, so come back to 48 kHz
  if (fx.normalize) apost.unshift('loudnorm=I=-14:TP=-1.5:LRA=11', 'aresample=48000');
  parts.push(`${aout}${[...apost, 'aresample=async=1'].join(',')}[aout]`);

  const args = ['-hide_banner', '-nostdin', '-y'];
  inputs.forEach((path, idx) => {
    const r = inputRanges?.[idx];
    if (r?.loop) args.push('-loop', '1', '-framerate', String(fps)); // a still image shown for as long as its overlay lasts
    if (r && r.ss > 0) args.push('-ss', fmt(r.ss));
    if (r && r.t > 0) args.push('-t', fmt(r.t + 0.5)); // a little slack so trims never run out of frames
    args.push('-i', path);
  });
  args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]');
  args.push(...encodingArgs({ format, fast, preset, crf, audio: true }));
  args.push('-t', fmt(total), '-map_metadata', '-1', '-progress', 'pipe:1', '-loglevel', 'error', output);
  return { args, duration: total, positions };
}

/**
 * Removes the parts of captions that fall inside `spans` ([start, end] pairs,
 * timeline seconds): a caption fully inside a span is dropped, one that
 * straddles a span keeps the parts outside it (words included). Used for
 * overlays that hide the captions while they are on screen.
 */
export function hideCaptionsDuring(captions, spans) {
  const cuts = (spans || []).filter(([a, b]) => b > a);
  if (!cuts.length) return captions || [];
  const out = [];
  for (const c of captions || []) {
    let pieces = [[c.start, c.end]];
    for (const [a, b] of cuts) {
      pieces = pieces.flatMap(([s, e]) => (e <= a || s >= b ? [[s, e]] : [[s, Math.min(e, a)], [Math.max(s, b), e]].filter(([x, y]) => y - x > 0.05)));
    }
    for (const [s, e] of pieces) {
      const words = c.words?.filter((w) => w.end > s && w.start < e).map((w) => ({ ...w, start: r3(Math.max(w.start, s)), end: r3(Math.min(w.end, e)) }));
      out.push({ ...c, start: r3(s), end: r3(e), words, text: words?.length ? words.map((w) => w.text).join(' ') : c.text });
    }
  }
  return out;
}

/** Timeline-relative captions for an item: shift the item's clip-relative captions by its position. */
export function shiftCaptions(captions, offset) {
  return (captions || []).map((c) => ({ ...c, start: r3(c.start + offset), end: r3(c.end + offset), words: c.words?.map((w) => ({ ...w, start: r3(w.start + offset), end: r3(w.end + offset) })) }));
}

export { keyframeExpr };
