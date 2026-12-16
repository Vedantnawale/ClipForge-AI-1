import { computeFrame } from './ffmpeg.js';
import { ProcessingError } from './errors.js';

/**
 * Layout maths: turns a layout choice + detected regions (faces / webcam) into
 * a list of output "bands", each one a crop of the source placed at a rectangle
 * of the output frame. Pure functions; the same maths is mirrored in the
 * frontend (utils/layout.js) for the editor preview.
 *
 *   fill        one person: a single crop that follows the speaker
 *   split       two people stacked (portrait output) or side by side (landscape)
 *   three       three people, same idea
 *   screenshare webcam strip on top (30%), the full screen fitted below (70%)
 *   fit         the whole source frame, letterboxed over a blurred copy of itself
 *                (screen recordings, text cards, slides: nothing is cropped away)
 *
 * 'auto' is not a layout but a preference: smart framing picks one of the above
 * per shot (see smartFraming.js) and stores the result in framing.segments.
 *
 * Regions are normalised source coordinates { cx, cy, w, h } in 0..1.
 */

export const LAYOUTS = ['fill', 'split', 'three', 'screenshare', 'fit'];
export const LAYOUT_CHOICES = ['auto', ...LAYOUTS];

export const LAYOUT_INFO = {
  fill: { label: 'Fill', people: 1, description: 'One speaker. The crop follows the person.' },
  split: { label: 'Split', people: 2, description: 'Two people, e.g. a podcast. Each gets a band.' },
  three: { label: 'Three', people: 3, description: 'Three-way call. Three bands.' },
  screenshare: { label: 'Screenshare', people: 1, description: 'Webcam on top, screen recording below.' },
  fit: { label: 'Fit', people: 0, description: 'Whole frame, nothing cropped, blurred edges.' },
};
export const AUTO_LAYOUT_INFO = { label: 'Auto', people: 0, description: 'Smart framing: the layout is chosen per shot and the crop follows the people.' };

export const DEFAULT_REGIONS = {
  fill: [],
  split: [{ cx: 0.25, cy: 0.5, w: 0.18, h: 0.32 }, { cx: 0.75, cy: 0.5, w: 0.18, h: 0.32 }],
  three: [{ cx: 0.17, cy: 0.5, w: 0.16, h: 0.3 }, { cx: 0.5, cy: 0.5, w: 0.16, h: 0.3 }, { cx: 0.83, cy: 0.5, w: 0.16, h: 0.3 }],
  screenshare: [{ cx: 0.86, cy: 0.8, w: 0.16, h: 0.28 }],
  fit: [],
};

export function regionsNeeded(layout) {
  return layout === 'split' ? 2 : layout === 'three' ? 3 : layout === 'fit' ? 0 : 1;
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** Fills missing regions with defaults so a layout always has the regions it needs. */
export function completeRegions(layout, regions = []) {
  const need = regionsNeeded(layout);
  const defaults = DEFAULT_REGIONS[layout] || [];
  const out = (regions || []).slice(0, need).map((r) => ({ cx: clamp(Number(r.cx), 0, 1), cy: clamp(Number(r.cy), 0, 1), w: clamp(Number(r.w) || 0.2, 0.02, 1), h: clamp(Number(r.h) || 0.3, 0.02, 1) }));
  while (out.length < need) out.push(defaults[out.length] || { cx: 0.5, cy: 0.5, w: 0.2, h: 0.3 });
  return out;
}

/** A crop window of `bandAspect` around a region, zoomed so the face is prominent (never upscaled past the source). */
export function cropAround(source, region, bandAspect, zoom = 2.8) {
  const sw = source.width, sh = source.height;
  let ch = clamp(region.h * sh * zoom, sh * 0.3, sh);
  let cw = ch * bandAspect;
  if (cw > sw) { cw = sw; ch = cw / bandAspect; }
  if (ch > sh) { ch = sh; cw = ch * bandAspect; }
  cw = even(Math.min(sw, cw)); ch = even(Math.min(sh, ch));
  const x = clamp(Math.round(region.cx * sw - cw / 2), 0, sw - cw);
  const y = clamp(Math.round(region.cy * sh - ch / 2), 0, sh - ch);
  return { x, y, w: cw, h: ch };
}

/**
 * @returns {{ layout, width, height, stack:'v'|'h'|null, bands: Array<{ crop:{x,y,w,h}, out:{x,y,w,h}, mode:'crop'|'fit', scaled?:{w,h} }>, regions }}
 */
export function computeLayout(source, { layout = 'fill', regions = [], aspectRatio = '9:16', focusX = 0.5, focusY = 0.5, resolution = '720p' } = {}) {
  if (!(source?.width > 0 && source?.height > 0)) throw new ProcessingError('Source dimensions unknown', { code: 'BAD_SOURCE' });
  if (!LAYOUTS.includes(layout)) layout = 'fill';
  const sw = source.width, sh = source.height;
  const filled = completeRegions(layout, regions);

  if (layout === 'fill') {
    let fx = focusX, fy = focusY;
    const r = (regions || [])[0];
    if (r) {
      // Convert the region centre into the focus fraction computeFrame expects.
      const probe = computeFrame(source, { aspectRatio, resolution });
      fx = probe.crop.w < sw ? clamp((r.cx * sw - probe.crop.w / 2) / (sw - probe.crop.w), 0, 1) : 0.5;
      fy = probe.crop.h < sh ? clamp((r.cy * sh - probe.crop.h / 2) / (sh - probe.crop.h), 0, 1) : 0.5;
    }
    const frame = computeFrame(source, { aspectRatio, focusX: fx, focusY: fy, resolution });
    return { layout, width: frame.width, height: frame.height, stack: null, regions: r ? [r] : [], bands: [{ crop: frame.crop, out: { x: 0, y: 0, w: frame.width, h: frame.height }, mode: 'crop' }], focusX: fx, focusY: fy };
  }

  const base = computeFrame(source, { aspectRatio, resolution });
  const W = base.width, H = base.height;
  const bands = [];

  if (layout === 'fit') {
    // Whole frame scaled to fit inside W×H; the gaps show a blurred, zoomed copy of the same frame.
    const scale = Math.min(W / sw, H / sh);
    const scaled = { w: even(sw * scale), h: even(sh * scale) };
    bands.push({ crop: { x: 0, y: 0, w: sw, h: sh }, out: { x: 0, y: 0, w: W, h: H }, mode: 'fitblur', scaled });
    return { layout, width: W, height: H, stack: null, regions: [], bands };
  }

  if (layout === 'screenshare') {
    const topH = even(H * 0.3);
    const bottomH = H - topH;
    bands.push({ crop: cropAround(source, filled[0], W / topH, 2.6), out: { x: 0, y: 0, w: W, h: topH }, mode: 'crop' });
    const scaledH = even(W * (sh / sw));
    if (scaledH <= bottomH) {
      bands.push({ crop: { x: 0, y: 0, w: sw, h: sh }, out: { x: 0, y: topH, w: W, h: bottomH }, mode: 'fit', scaled: { w: W, h: scaledH } });
    } else {
      const ch = even(sw * (bottomH / W));
      bands.push({ crop: { x: 0, y: Math.round((sh - ch) / 2), w: sw, h: Math.min(sh, ch) }, out: { x: 0, y: topH, w: W, h: bottomH }, mode: 'crop' });
    }
    return { layout, width: W, height: H, stack: 'v', regions: filled, bands };
  }

  const n = filled.length;
  const stack = W < H ? 'v' : 'h';
  let offset = 0;
  for (let i = 0; i < n; i += 1) {
    const isLast = i === n - 1;
    let out;
    if (stack === 'v') {
      const bh = isLast ? H - offset : even(H / n);
      out = { x: 0, y: offset, w: W, h: bh };
      offset += bh;
    } else {
      const bw = isLast ? W - offset : even(W / n);
      out = { x: offset, y: 0, w: bw, h: H };
      offset += bw;
    }
    bands.push({ crop: cropAround(source, filled[i], out.w / out.h), out, mode: 'crop' });
  }
  return { layout, width: W, height: H, stack, regions: filled, bands };
}

/** Linear interpolation of a keyframe track at time t (clamped at the ends). */
export function trackAt(track, t) {
  if (!track?.length) return null;
  if (t <= track[0].t) return { cx: track[0].cx, cy: track[0].cy };
  const last = track[track.length - 1];
  if (t >= last.t) return { cx: last.cx, cy: last.cy };
  for (let i = 1; i < track.length; i += 1) {
    const a = track[i - 1], b = track[i];
    if (t <= b.t) {
      const f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      return { cx: a.cx + (b.cx - a.cx) * f, cy: a.cy + (b.cy - a.cy) * f };
    }
  }
  return { cx: last.cx, cy: last.cy };
}

/** Finds the segment containing absolute time t (or the nearest one). */
export function segmentAt(segments, t) {
  if (!segments?.length) return null;
  for (const s of segments) if (t >= s.start && t < s.end) return s;
  return t < segments[0].start ? segments[0] : segments[segments.length - 1];
}

/** Regions of a segment at time t: tracks move the centres, sizes stay fixed. */
export function regionsAt(segment, t) {
  if (!segment) return [];
  return (segment.regions || []).map((r, i) => {
    const p = trackAt(segment.tracks?.[i], t);
    return p ? { ...r, cx: p.cx, cy: p.cy } : r;
  });
}

/** True when the layout needs FFmpeg's filter_complex (more than one band, or padding). */
export function isSimpleLayout(layoutResult) {
  return layoutResult.bands.length === 1 && layoutResult.bands[0].mode === 'crop';
}

/** The effective layout name of a framing at time t: the segment's layout when smart framing ran, else the clip-level one. */
export function layoutAt(framing, t) {
  const seg = segmentAt(framing?.segments, t);
  if (seg) return seg.layout;
  const l = framing?.layout;
  return LAYOUTS.includes(l) ? l : 'fill';
}

/**
 * Layout at source time t: uses the framing segment covering t (its layout and,
 * when a track exists, the region positions interpolated at t). Falls back to the
 * clip-level layout/regions when there are no segments.
 */
export function computeLayoutAt(source, framing, t, opts = {}) {
  const seg = segmentAt(framing?.segments, t);
  if (seg) return computeLayout(source, { ...opts, layout: seg.layout, regions: regionsAt(seg, t) });
  const layout = LAYOUTS.includes(framing?.layout) ? framing.layout : 'fill';
  return computeLayout(source, { ...opts, layout, regions: framing?.regions || [] });
}

/**
 * Layout for one framing segment with per-band crop keyframes, ready for the
 * renderer. Keyframe times are relative to `timeOrigin` (the render start), so
 * FFmpeg's `t` can be used directly. Bands without movement get no keyframes.
 */
export function computeSegmentLayout(source, segment, opts = {}, timeOrigin = segment.start) {
  const base = computeLayout(source, { ...opts, layout: segment.layout, regions: regionsAt(segment, segment.start) });
  const times = new Set();
  for (const track of segment.tracks || []) for (const k of track || []) if (k.t >= segment.start - 0.001 && k.t <= segment.end + 0.001) times.add(k.t);
  if (!times.size) return base;
  const sorted = [...times].sort((a, b) => a - b);
  const perBand = base.bands.map(() => []);
  for (const t of sorted) {
    const lay = computeLayout(source, { ...opts, layout: segment.layout, regions: regionsAt(segment, t) });
    lay.bands.forEach((b, i) => perBand[i].push({ t: Math.round((t - timeOrigin) * 1000) / 1000, x: b.crop.x, y: b.crop.y }));
  }
  base.bands.forEach((b, i) => {
    const keys = perBand[i].filter((k, j, arr) => j === 0 || k.x !== arr[j - 1].x || k.y !== arr[j - 1].y || j === arr.length - 1);
    if (keys.length > 1 && keys.some((k) => k.x !== keys[0].x || k.y !== keys[0].y)) b.keyframes = keys;
  });
  return base;
}

/**
 * Turns a clip's framing into what the renderer needs for [start,end]:
 * `layout` (output size + the layout of the first segment, used for captions)
 * and `segments` (one per shot, times relative to `start`, with crop keyframes)
 * when smart framing produced them. Without segments the clip-level layout and
 * regions are used for the whole range, as before.
 */
export function renderPlan(source, framing, { start, end, aspectRatio, focusX, focusY, resolution }) {
  const opts = { aspectRatio, focusX, focusY, resolution };
  const segs = (framing?.segments || [])
    .map((seg) => ({ ...seg, start: Math.max(start, seg.start), end: Math.min(end, seg.end) }))
    .filter((seg) => seg.end - seg.start > 0.05)
    .sort((a, b) => a.start - b.start);
  if (!segs.length) {
    const layout = LAYOUTS.includes(framing?.layout) ? framing.layout : 'fill';
    return { layout: computeLayout(source, { ...opts, layout, regions: framing?.regions || [] }), segments: null };
  }
  // Fill gaps (a range outside every segment) with the neighbouring segment so the concat covers [start,end].
  const covered = [];
  let cursor = start;
  for (const seg of segs) {
    if (seg.start - cursor > 0.05) covered.push({ ...seg, start: cursor, end: seg.start });
    covered.push(seg);
    cursor = seg.end;
  }
  if (end - cursor > 0.05) covered.push({ ...segs[segs.length - 1], start: cursor, end });
  const segments = covered.map((seg) => ({ start: seg.start - start, end: seg.end - start, layout: computeSegmentLayout(source, seg, opts, seg.start) }));
  return { layout: segments[0].layout, segments };
}
