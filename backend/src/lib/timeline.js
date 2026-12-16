import { ProcessingError } from './errors.js';
import { escapeFilterPath, framedChain, encodingArgs, keyframeExpr } from './ffmpeg.js';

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

export const TRANSITION_TYPES = ['fade', 'dissolve', 'zoom', 'slideleft', 'slideright', 'slideup', 'slidedown', 'wipe', 'blur'];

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
};

export const MIN_TRANSITION = 0.2;
export const MAX_TRANSITION = 3;

const r3 = (n) => Math.round(n * 1000) / 1000;
const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(3));
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export const itemDuration = (item) => Math.max(0, (item.out ?? 0) - (item.in ?? 0));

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

/**
 * Builds the FFmpeg arguments for a composition.
 * @param {object} p
 * @param {Array<{id,inputIndex,in,out,hasAudio,volume,muted,layout,segments}>} p.items video track, in order
 * @param {Array<{afterItemId,type,duration}>} p.transitions
 * @param {Array<{inputIndex,in,out,start,box:{x,y,w,h},opacity,hasAudio,muted,volume}>} p.overlays
 * @param {Array<{inputIndex,in,out,start,volume,fadeIn,fadeOut,muted,hasAudio}>} p.audio flattened music / sfx items
 * @param {string[]} p.inputs file paths, index = inputIndex (each item has its own input; seeks are done with -ss on the input)
 * @param {{ss:number,t:number}[]} p.inputRanges per input seek + length (seconds)
 */
export function buildCompositionArgs({ output, width, height, fps = 30, items, transitions = [], overlays = [], audio = [], inputs, inputRanges, fadeIn = 0, fadeOut = 0, assPath, format = 'mp4', fast = false, preset = 'veryfast', crf = 23 }) {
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

  // --- overlays (picture in picture) ---
  const mixInputs = [];
  overlays.forEach((o, k) => {
    const dur = itemDuration(o);
    if (!(dur > 0)) return;
    const ow = even(W * Math.max(0.05, Math.min(1, o.box?.w ?? 1))), oh = even(H * Math.max(0.05, Math.min(1, o.box?.h ?? 1)));
    const ox = Math.round(W * Math.max(0, Math.min(1, o.box?.x ?? 0))), oy = Math.round(H * Math.max(0, Math.min(1, o.box?.y ?? 0)));
    const opacity = Math.max(0, Math.min(1, o.opacity ?? 1));
    const chain = [`[${o.inputIndex}:v]trim=0:${fmt(dur)}`, `setpts=PTS-STARTPTS+${fmt(o.start)}/TB`, `scale=${ow}:${oh}:flags=bicubic`, `fps=${fps}`, 'format=yuva420p'];
    if (opacity < 0.999) chain.push(`colorchannelmixer=aa=${fmt(opacity)}`);
    parts.push(`${chain.join(',')}[o${k}]`);
    const next = `[vo${k}]`;
    parts.push(`${vcur}[o${k}]overlay=${ox}:${oy}:eof_action=pass:enable='between(t,${fmt(o.start)},${fmt(o.start + dur)})'${next}`);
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
    mixInputs.push(`[m${k}]`);
  });

  // --- final mix + fades + captions ---
  let aout = acur;
  if (mixInputs.length) {
    parts.push(`${acur}${mixInputs.join('')}amix=inputs=${mixInputs.length + 1}:normalize=0:duration=first:dropout_transition=0[amix]`);
    aout = '[amix]';
  }
  const fi = Math.max(0, Math.min(fadeIn, total / 2)), fo = Math.max(0, Math.min(fadeOut, total / 2));
  const vpost = [];
  const apost = [];
  if (fi > 0) { vpost.push(`fade=t=in:st=0:d=${fmt(fi)}`); apost.push(`afade=t=in:st=0:d=${fmt(fi)}`); }
  if (fo > 0) { vpost.push(`fade=t=out:st=${fmt(total - fo)}:d=${fmt(fo)}`); apost.push(`afade=t=out:st=${fmt(total - fo)}:d=${fmt(fo)}`); }
  if (assPath) vpost.push(`subtitles='${escapeFilterPath(assPath)}'`);
  vpost.push('format=yuv420p');
  parts.push(`${vcur}${vpost.join(',')}[vout]`);
  parts.push(`${aout}${[...apost, 'aresample=async=1'].join(',')}[aout]`);

  const args = ['-hide_banner', '-nostdin', '-y'];
  inputs.forEach((path, idx) => {
    const r = inputRanges?.[idx];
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
