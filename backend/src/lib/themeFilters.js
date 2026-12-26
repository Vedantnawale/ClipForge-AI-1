import { resolveEffects, resolveScene, cardRect, hasEffects, gradeModel, glowOf, grainStrength, LEAK, SHAKE, PUSH_MAX, OPEN_ZOOM, FADE_SECONDS, FLASH_SECONDS, FLICKER, CHROMA_MAX, LETTERBOX_MAX } from '../../../shared/themes/effects.js';
import { escapeFilterPath } from './ffmpeg.js';

/**
 * FFmpeg filters for a reel theme (see shared/themes). Two stages, both
 * written as filter_complex parts so the clip render and the timeline render
 * use the very same code:
 *
 *   themePicture  the framed picture only: slow zoom / shake, colour grade,
 *                 duotone, colour fringe, glow, vignette, and for a "card"
 *                 scene the coloured page with the picture as a rounded card
 *                 (captions that go behind the card are burned on the page).
 *   themeFinish   the whole frame, after overlays: light leak, grain, cinema
 *                 bars and the opening / ending fade or flash.
 *
 * Captions are burned after both, so they stay crisp. Every filter is CPU
 * only and is left out when its amount is zero.
 */
const f3 = (n) => (Math.round(n * 1000) / 1000).toString();
const hex0x = (h) => `0x${String(h).replace('#', '')}`;
const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

export { hasEffects };

/**
 * The colour grade as a list of filters: the three steps of `gradeModel`
 * (shared/themes/effects.js), which the editor's preview draws from the same
 * numbers. `flicker` rides on the brightness.
 */
export function gradeFilters(e) {
  const m = gradeModel(e);
  const out = [];
  const flick = e.flicker > 0.001 ? `+${f3(FLICKER.amount * e.flicker)}*sin(2*PI*t*${FLICKER.f1})*sin(2*PI*t*${FLICKER.f2})` : '';
  if (m?.sepia) out.push(`colorchannelmixer=${m.sepiaMatrix.map((row) => `${row.map(f3).join(':')}:0`).join(':').replace(/:0$/, '')}`);
  if (m?.eq.on || flick) {
    const eq = m?.eq || { contrast: 1, saturation: 1, brightness: 0 };
    out.push(`eq=contrast=${f3(eq.contrast)}:saturation=${f3(eq.saturation)}:brightness='${f3(eq.brightness)}${flick}'${flick ? ':eval=frame' : ''}`);
  }
  if (m?.curved) {
    const pts = (t) => t.map((v, i) => `${f3(i / (t.length - 1))}/${f3(v)}`).join(' ');
    out.push(`curves=r='${pts(m.tables.r)}':g='${pts(m.tables.g)}':b='${pts(m.tables.b)}'`);
  }
  return out;
}

/**
 * The picture stage. `inLabel` is the framed W x H picture (timestamps from 0).
 * Returns `{ parts, out }`: filter_complex parts and the label of the result;
 * no parts and `out === inLabel` when the theme does not touch the picture.
 */
export function themePicture({ theme, W, H, fps = 30, duration, inLabel, tag = 'th', assBackPath = null, fontsDir = null }) {
  if (!hasEffects(theme)) return { parts: [], out: inLabel };
  const e = resolveEffects(theme.effects);
  const scene = resolveScene(theme.scene);
  const parts = [];
  const chain = [];
  const D = Math.max(0.1, duration || 1);

  // --- geometry: slow zoom, the zoom-out opening and the hand-held shake, in one scale + crop ---
  const shaking = e.shake > 0.001;
  const zoom = [];
  if (e.push > 0.001) zoom.push(`(1+${f3(PUSH_MAX * e.push)}*min(1,t/${f3(D)}))`);
  if (e.opening === 'zoom') zoom.push(`(1+${f3(OPEN_ZOOM.from - 1)}*max(0,1-t/${OPEN_ZOOM.seconds}))`);
  if (shaking) zoom.push(String(SHAKE.zoom));
  if (zoom.length) {
    const z = zoom.join('*');
    const a = 0.012 * e.shake;
    const sx = shaking ? `-${f3(W * a)}*(sin(2*PI*t*${SHAKE.f1})+0.5*sin(2*PI*t*${SHAKE.f2}))` : '';
    const sy = shaking ? `-${f3(H * a)}*(sin(2*PI*t*${SHAKE.f3}+1)+0.5*sin(2*PI*t*${SHAKE.f4}))` : '';
    // the crop is placed from the zoom itself: its own `iw` is the size the filter started with, not the size of the zoomed frame
    chain.push(`scale=w='iw*${z}':h='ih*${z}':eval=frame`, `crop=${W}:${H}:x='${W}*(${z}-1)/2${sx}':y='${H}*(${z}-1)/2${sy}'`);
  }
  if (e.motionBlur > 0.05) chain.push(e.motionBlur > 0.6 ? "tmix=frames=5:weights='1 2 3 2 1'" : "tmix=frames=3:weights='1 2 1'");

  // --- colour ---
  if (e.duotone) {
    const d = rgbOf(e.duotoneDark), l = rgbOf(e.duotoneLight);
    const lut = (i) => `'${d[i]}+(${l[i] - d[i]})*val/255'`;
    chain.push('hue=s=0', 'eq=contrast=1.3', 'format=gbrp', `lutrgb=r=${lut(0)}:g=${lut(1)}:b=${lut(2)}`, 'format=yuv420p');
  } else chain.push(...gradeFilters(e));
  if (e.chroma > 0.01 && !e.duotone) {
    const n = Math.max(1, Math.round(W * CHROMA_MAX * e.chroma));
    chain.push('format=gbrp', `rgbashift=rh=${-n}:bh=${n}`, 'format=yuv420p');
  }
  let cur = inLabel;
  const flush = (label) => { if (chain.length) { parts.push(`${cur}${chain.join(',')}${label}`); cur = label; chain.length = 0; } };

  // --- glow: a blurred copy screened over the brightness only (the colours stay put) ---
  if (e.glow > 0.01) {
    flush(`[${tag}g0]`);
    // the curves of the grade leave the picture in RGB, where the first plane is green: go back to YUV so the glow is screened onto the brightness
    parts.push(`${cur}format=yuv420p,split=2[${tag}ga][${tag}gb]`);
    parts.push(`[${tag}gb]gblur=sigma=${f3(glowOf(e.glow, W).sigma)}[${tag}gc]`);
    parts.push(`[${tag}ga][${tag}gc]blend=c0_mode=screen:c0_opacity=${f3(glowOf(e.glow, W).opacity)}:shortest=1[${tag}g1]`);
    cur = `[${tag}g1]`;
  }
  if (e.vignette > 0.01) chain.push(`vignette=angle=${f3(0.25 + 0.7 * e.vignette)}:aspect=${f3(Math.max(0.5, Math.min(2, W / H)))}`);

  // --- scene: the picture as a rounded card on a coloured page ---
  if (scene.type === 'card') {
    const r = cardRect(scene, W, H);
    chain.push(`scale=${r.w}:${r.h}:flags=bicubic`, 'format=yuv420p');
    flush(`[${tag}c0]`);
    const R = Math.max(0, r.r);
    // the mask is drawn once (one frame) and repeated
    const inside = R > 0 ? `255*clip(${R}+0.5-hypot(max(0,${R}-min(X,${r.w - 1}-X)),max(0,${R}-min(Y,${r.h - 1}-Y))),0,1)` : '255';
    parts.push(`color=c=white:s=${r.w}x${r.h}:r=${fps},format=gray,geq=lum='${inside}',trim=end_frame=1,loop=loop=-1:size=1:start=0[${tag}cm]`);
    parts.push(`[${tag}c0][${tag}cm]alphamerge[${tag}ca]`);
    const page = [`color=c=${hex0x(scene.background)}:s=${W}x${H}:r=${fps}`, 'format=yuv420p'];
    if (assBackPath) page.push(`subtitles='${escapeFilterPath(assBackPath)}'${fontsDir ? `:fontsdir='${escapeFilterPath(fontsDir)}'` : ''}`);
    parts.push(`${page.join(',')}[${tag}cp]`);
    parts.push(`[${tag}cp][${tag}ca]overlay=${r.x}:${r.y}:shortest=1:format=auto,format=yuv420p[${tag}cs]`);
    cur = `[${tag}cs]`;
  }
  flush(`[${tag}p]`);
  return { parts, out: cur };
}

/** The finishing stage, on the whole frame. Same return shape as `themePicture`. */
export function themeFinish({ theme, W, H, fps = 30, duration, inLabel, tag = 'tf' }) {
  if (!hasEffects(theme)) return { parts: [], out: inLabel };
  const e = resolveEffects(theme.effects);
  const D = Math.max(0.1, duration || 1);
  const parts = [];
  let cur = inLabel;
  if (e.leak > 0.01) {
    parts.push(`gradients=s=${W}x${H}:r=${fps}:c0=${hex0x(e.leakColor)}:c1=black:x0=0:y0=0:x1=${Math.round(W * LEAK.x1)}:y1=${Math.round(H * LEAK.y1)}:nb_colors=2:speed=${(LEAK.speed / fps).toFixed(5)},format=gbrp[${tag}lk]`);
    parts.push(`${cur}format=gbrp[${tag}lb]`);
    parts.push(`[${tag}lb][${tag}lk]blend=all_mode=screen:all_opacity=${f3(LEAK.opacity * e.leak)}:shortest=1,format=yuv420p[${tag}l]`);
    cur = `[${tag}l]`;
  }
  const chain = [];
  // grain on the brightness only: noise on the colour planes is not centred on zero and would tint the picture green
  if (e.grain > 0.01) chain.push(`noise=c0s=${grainStrength(e.grain)}:c0f=t+u`);
  if (e.letterbox > 0.001) {
    const bh = Math.max(2, Math.round(H * LETTERBOX_MAX * e.letterbox));
    chain.push(`drawbox=x=0:y=0:w=iw:h=${bh}:color=black:t=fill`, `drawbox=x=0:y=ih-${bh}:w=iw:h=${bh}:color=black:t=fill`);
  }
  if (e.opening === 'fade') chain.push(`fade=t=in:st=0:d=${Math.min(FADE_SECONDS, D / 2)}`);
  if (e.opening === 'flash') chain.push(`fade=t=in:st=0:d=${Math.min(FLASH_SECONDS, D / 2)}:color=white`);
  if (e.ending === 'fade') { const d = Math.min(FADE_SECONDS, D / 2); chain.push(`fade=t=out:st=${f3(D - d)}:d=${f3(d)}`); }
  if (e.ending === 'flash') { const d = Math.min(FLASH_SECONDS, D / 2); chain.push(`fade=t=out:st=${f3(D - d)}:d=${f3(d)}:color=white`); }
  if (chain.length) { parts.push(`${cur}${chain.join(',')}[${tag}o]`); cur = `[${tag}o]`; }
  return { parts, out: cur };
}
