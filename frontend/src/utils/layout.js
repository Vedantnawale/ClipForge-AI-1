/**
 * Mirror of backend/src/lib/layout.js + computeFrame so the editor preview
 * shows exactly what FFmpeg will render. Keep the two in sync.
 */
export const LAYOUTS = ['fill', 'split', 'three', 'screenshare', 'fit'];
/** What a project or clip may ask for: 'auto' (smart framing picks a layout per shot) or a fixed layout. */
export const LAYOUT_CHOICES = ['auto', ...LAYOUTS];
export const LAYOUT_INFO = {
  auto: { label: 'Auto', people: 0, description: 'Smart framing: the layout is chosen per shot and the crop follows the people.' },
  fill: { label: 'Fill', people: 1, description: 'One speaker. The crop follows the person.' },
  split: { label: 'Split', people: 2, description: 'Two people, e.g. a podcast. Each gets a band.' },
  three: { label: 'Three', people: 3, description: 'Three-way call. Three bands.' },
  screenshare: { label: 'Screenshare', people: 1, description: 'Webcam on top, screen recording below.' },
  fit: { label: 'Fit', people: 0, description: 'Whole frame, nothing cropped, blurred edges.' },
};
export const DEFAULT_REGIONS = {
  fill: [],
  split: [{ cx: 0.25, cy: 0.5, w: 0.18, h: 0.32 }, { cx: 0.75, cy: 0.5, w: 0.18, h: 0.32 }],
  three: [{ cx: 0.17, cy: 0.5, w: 0.16, h: 0.3 }, { cx: 0.5, cy: 0.5, w: 0.16, h: 0.3 }, { cx: 0.83, cy: 0.5, w: 0.16, h: 0.3 }],
  screenshare: [{ cx: 0.86, cy: 0.8, w: 0.16, h: 0.28 }],
  fit: [],
};
const RATIOS = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '4:5': 4 / 5 };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function regionsNeeded(layout) {
  return layout === 'split' ? 2 : layout === 'three' ? 3 : layout === 'fit' ? 0 : 1;
}

/** Linear interpolation of a keyframe track [{t,cx,cy}] at time t (clamped at the ends). */
export function trackAt(track, t) {
  if (!track?.length) return null;
  if (t <= track[0].t) return { cx: track[0].cx, cy: track[0].cy };
  const last = track[track.length - 1];
  if (t >= last.t) return { cx: last.cx, cy: last.cy };
  for (let i = 1; i < track.length; i += 1) {
    const a = track[i - 1], b = track[i];
    if (t <= b.t) { const f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t); return { cx: a.cx + (b.cx - a.cx) * f, cy: a.cy + (b.cy - a.cy) * f }; }
  }
  return { cx: last.cx, cy: last.cy };
}

/** The framing segment (shot) containing source time t, or the nearest one. */
export function segmentAt(segments, t) {
  if (!segments?.length) return null;
  for (const s of segments) if (t >= s.start && t < s.end) return s;
  return t < segments[0].start ? segments[0] : segments[segments.length - 1];
}

/** Regions of a segment at time t: tracks move the centres, sizes stay fixed. */
export function regionsAt(segment, t) {
  if (!segment) return [];
  return (segment.regions || []).map((r, i) => { const p = trackAt(segment.tracks?.[i], t); return p ? { ...r, cx: p.cx, cy: p.cy } : r; });
}

/** Effective layout name at time t (segment layout when smart framing ran, else the clip-level one). */
export function layoutAt(framing, t) {
  const seg = segmentAt(framing?.segments, t);
  if (seg) return seg.layout;
  return LAYOUTS.includes(framing?.layout) ? framing.layout : 'fill';
}

/** Layout at source time t, mirroring the backend's computeLayoutAt (segment layout + interpolated regions). */
export function computeLayoutAt(source, framing, t, opts = {}) {
  const seg = segmentAt(framing?.segments, t);
  if (seg) return computeLayout(source, { ...opts, layout: seg.layout, regions: regionsAt(seg, t) });
  const layout = LAYOUTS.includes(framing?.layout) ? framing.layout : 'fill';
  return computeLayout(source, { ...opts, layout, regions: framing?.regions || [] });
}

export function completeRegions(layout, regions = []) {
  const need = regionsNeeded(layout);
  const defaults = DEFAULT_REGIONS[layout] || [];
  const out = (regions || []).slice(0, need).map((r) => ({ cx: clamp(Number(r.cx), 0, 1), cy: clamp(Number(r.cy), 0, 1), w: clamp(Number(r.w) || 0.2, 0.02, 1), h: clamp(Number(r.h) || 0.3, 0.02, 1) }));
  while (out.length < need) out.push(defaults[out.length] || { cx: 0.5, cy: 0.5, w: 0.2, h: 0.3 });
  return out;
}

export function computeFrame(source, { aspectRatio = 'source', focusX = 0.5, focusY = 0.5, resolution = '720p' } = {}) {
  const sw = source.width, sh = source.height;
  const srcRatio = sw / sh;
  const ratio = RATIOS[aspectRatio] || srcRatio;
  let cw = sw, ch = sh, cx = 0, cy = 0;
  if (Math.abs(ratio - srcRatio) > 0.001) {
    if (srcRatio > ratio) { cw = Math.floor(sh * ratio); cx = Math.floor((sw - cw) * clamp(focusX, 0, 1)); } else { ch = Math.floor(sw / ratio); cy = Math.floor((sh - ch) * clamp(focusY, 0, 1)); }
  }
  cw = even(cw); ch = even(ch);
  cx = Math.max(0, Math.min(sw - cw, cx)); cy = Math.max(0, Math.min(sh - ch, cy));
  const shortSides = { '480p': 480, '720p': 720, '1080p': 1080, '2160p': 2160 };
  let ow = cw, oh = ch;
  const target = shortSides[resolution];
  if (target) { const scale = resolution === '2160p' ? target / Math.min(cw, ch) : Math.min(1, target / Math.min(cw, ch)); ow = even(cw * scale); oh = even(ch * scale); }
  // 4K is always scaled up to the exact size for the shape, as on the server
  if (resolution === '2160p') { const r = RATIOS[aspectRatio] || cw / ch; if (cw <= ch) { ow = 2160; oh = even(2160 / r); } else { oh = 2160; ow = even(2160 * r); } }
  return { crop: { w: cw, h: ch, x: cx, y: cy }, width: ow, height: oh, needsCrop: cw !== sw || ch !== sh };
}

function cropAround(source, region, bandAspect, zoom = 2.8) {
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

export function computeLayout(source, { layout = 'fill', regions = [], aspectRatio = '9:16', focusX = 0.5, focusY = 0.5, resolution = '720p' } = {}) {
  if (!(source?.width > 0 && source?.height > 0)) return null;
  if (!LAYOUTS.includes(layout)) layout = 'fill';
  const sw = source.width, sh = source.height;
  const filled = completeRegions(layout, regions);
  if (layout === 'fill') {
    let fx = focusX, fy = focusY;
    const r = (regions || [])[0];
    if (r) {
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
    const scale = Math.min(W / sw, H / sh);
    bands.push({ crop: { x: 0, y: 0, w: sw, h: sh }, out: { x: 0, y: 0, w: W, h: H }, mode: 'fitblur', scaled: { w: even(sw * scale), h: even(sh * scale) } });
    return { layout, width: W, height: H, stack: null, regions: [], bands };
  }
  if (layout === 'screenshare') {
    const topH = even(H * 0.3);
    const bottomH = H - topH;
    bands.push({ crop: cropAround(source, filled[0], W / topH, 2.6), out: { x: 0, y: 0, w: W, h: topH }, mode: 'crop' });
    const scaledH = even(W * (sh / sw));
    if (scaledH <= bottomH) bands.push({ crop: { x: 0, y: 0, w: sw, h: sh }, out: { x: 0, y: topH, w: W, h: bottomH }, mode: 'fit', scaled: { w: W, h: scaledH } });
    else { const ch = even(sw * (bottomH / W)); bands.push({ crop: { x: 0, y: Math.round((sh - ch) / 2), w: sw, h: Math.min(sh, ch) }, out: { x: 0, y: topH, w: W, h: bottomH }, mode: 'crop' }); }
    return { layout, width: W, height: H, stack: 'v', regions: filled, bands };
  }
  const n = filled.length;
  const stack = W < H ? 'v' : 'h';
  let offset = 0;
  for (let i = 0; i < n; i += 1) {
    const isLast = i === n - 1;
    let out;
    if (stack === 'v') { const bh = isLast ? H - offset : even(H / n); out = { x: 0, y: offset, w: W, h: bh }; offset += bh; } else { const bw = isLast ? W - offset : even(W / n); out = { x: offset, y: 0, w: bw, h: H }; offset += bw; }
    bands.push({ crop: cropAround(source, filled[i], out.w / out.h), out, mode: 'crop' });
  }
  return { layout, width: W, height: H, stack, regions: filled, bands };
}
