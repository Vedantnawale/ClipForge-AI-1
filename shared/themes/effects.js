/**
 * Visual effects of a reel theme, as plain numbers. The export turns them into
 * FFmpeg filters (backend/src/lib/themeFilters.js); the editor draws a close
 * match with CSS (`cssLook` below). Both start from `resolveEffects`, so a
 * slider means the same thing in both places.
 *
 * Nothing here is on unless a theme or the user turns it on.
 */
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(n)) ? Number(n) : lo));
const HEX = /^#[0-9a-fA-F]{6}$/;
const hex = (v, fallback) => (HEX.test(v || '') ? v.toUpperCase() : fallback);

/**
 * Colour grades. Every number is "how far from neutral":
 * contrast / saturation / brightness / gamma as offsets, warmth (+ orange, - blue),
 * tint (+ magenta, - green), teal (teal shadows with orange highlights),
 * sepia (brown wash), fade (lifted blacks, like faded film).
 */
export const GRADES = {
  none: { label: 'None' },
  'teal-orange': { label: 'Teal & orange', contrast: 0.1, saturation: 0.12, teal: 0.6, warmth: 0.08 },
  'dark-cine': { label: 'Dark cinema', contrast: 0.2, saturation: -0.3, brightness: -0.05, teal: 0.3, warmth: -0.12, fade: 0.1 },
  film: { label: 'Film stock', contrast: 0.04, saturation: -0.06, warmth: 0.22, fade: 0.5, gamma: 0.04 },
  moody: { label: 'Moody', contrast: 0.12, saturation: -0.32, brightness: -0.07, teal: 0.45, tint: -0.15, fade: 0.3 },
  luxe: { label: 'Soft gold', contrast: 0.08, saturation: -0.12, warmth: 0.18, fade: 0.15, gamma: 0.03 },
  vivid: { label: 'Vivid', contrast: 0.1, saturation: 0.22, brightness: 0.02 },
  clean: { label: 'Clean', contrast: 0.04, saturation: 0.04, brightness: 0.03 },
  doc: { label: 'Documentary', contrast: 0.09, saturation: -0.16, warmth: -0.04 },
  mono: { label: 'Black & white', contrast: 0.14, saturation: -1 },
  vintage: { label: 'Vintage', contrast: -0.04, saturation: -0.25, sepia: 0.55, fade: 0.5, warmth: 0.15 },
  warm: { label: 'Warm & soft', contrast: -0.04, saturation: -0.04, warmth: 0.3, fade: 0.2, gamma: 0.05 },
  pastel: { label: 'Pastel', contrast: -0.06, saturation: -0.1, warmth: 0.1, fade: 0.32, brightness: 0.03 },
  retro: { label: 'Retro tape', contrast: 0.1, saturation: 0.16, warmth: 0.2, fade: 0.25 },
  neon: { label: 'Neon night', contrast: 0.24, saturation: 0.3, brightness: -0.05, teal: 0.45, tint: 0.4 },
};
export const GRADE_IDS = Object.keys(GRADES);
export const OPENINGS = ['none', 'fade', 'flash', 'zoom'];
export const ENDINGS = ['none', 'fade', 'flash'];

export const DEFAULT_EFFECTS = {
  grade: 'none', gradeAmount: 1,
  grain: 0, vignette: 0, glow: 0,
  leak: 0, leakColor: '#FF8A3D',
  flicker: 0, chroma: 0, letterbox: 0,
  shake: 0, push: 0, motionBlur: 0,
  duotone: false, duotoneDark: '#14532D', duotoneLight: '#F6F3EA',
  opening: 'none', ending: 'none',
};

/** The sliders of the effects panel: [key, label, hint]. */
export const EFFECT_SLIDERS = [
  ['grain', 'Film grain', 'Moving noise over the picture.'],
  ['vignette', 'Vignette', 'Darker corners.'],
  ['glow', 'Glow', 'Soft bloom on the bright parts.'],
  ['leak', 'Light leak', 'A warm wash of light drifting across the frame.'],
  ['flicker', 'Film flicker', 'Uneven brightness, like old film.'],
  ['chroma', 'Colour fringe', 'Red and blue pulled apart, like old tape.'],
  ['letterbox', 'Cinema bars', 'Black bars at the top and bottom.'],
  ['shake', 'Camera shake', 'A gentle hand-held wobble.'],
  ['push', 'Slow zoom', 'The picture creeps closer over the clip.'],
  ['motionBlur', 'Motion blur', 'Blends neighbouring frames. Shown in the export only.'],
];

export const DEFAULT_SCENE = { type: 'full', background: '#F6F3EA', cardScale: 0.78, cardY: 0.5, radius: 0.06 };

/** Effects with every field present and in range, and the grade already scaled by its amount. */
export function resolveEffects(effects) {
  const e = { ...DEFAULT_EFFECTS, ...(effects || {}) };
  const out = {
    grade: GRADES[e.grade] ? e.grade : 'none',
    gradeAmount: clamp(e.gradeAmount, 0, 1.5),
    leakColor: hex(e.leakColor, DEFAULT_EFFECTS.leakColor),
    duotone: Boolean(e.duotone), duotoneDark: hex(e.duotoneDark, DEFAULT_EFFECTS.duotoneDark), duotoneLight: hex(e.duotoneLight, DEFAULT_EFFECTS.duotoneLight),
    opening: OPENINGS.includes(e.opening) ? e.opening : 'none',
    ending: ENDINGS.includes(e.ending) ? e.ending : 'none',
  };
  for (const [k] of EFFECT_SLIDERS) out[k] = clamp(e[k], 0, 1);
  const g = GRADES[out.grade], a = out.gradeAmount;
  const v = (k) => (g[k] || 0) * a;
  out.g = { contrast: v('contrast'), saturation: Math.max(-1, v('saturation')), brightness: v('brightness'), gamma: v('gamma'), warmth: v('warmth'), tint: v('tint'), teal: v('teal'), sepia: v('sepia'), fade: v('fade') };
  out.g.on = Object.values(out.g).some((n) => Math.abs(n) > 0.001);
  return out;
}

export function resolveScene(scene) {
  const s = { ...DEFAULT_SCENE, ...(scene || {}) };
  return { type: s.type === 'card' ? 'card' : 'full', background: hex(s.background, DEFAULT_SCENE.background), cardScale: clamp(s.cardScale, 0.4, 1), cardY: clamp(s.cardY, 0.2, 0.8), radius: clamp(s.radius, 0, 0.25) };
}

/** Whether a theme changes the picture at all (a clip without one renders exactly as before). */
export function hasEffects(theme) {
  if (!theme) return false;
  const e = resolveEffects(theme.effects);
  return e.g.on || e.duotone || e.opening !== 'none' || e.ending !== 'none' || EFFECT_SLIDERS.some(([k]) => e[k] > 0.001) || resolveScene(theme.scene).type === 'card';
}

/** Rectangle of the picture card inside a W x H frame (even numbers: video sizes). */
export function cardRect(scene, W, H) {
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const w = even(W * scene.cardScale), h = even(H * scene.cardScale);
  const x = Math.round((W - w) / 2);
  const y = Math.round(Math.max(0, Math.min(H - h, H * scene.cardY - h / 2)));
  return { x, y, w, h, r: Math.round(w * scene.radius) };
}

/* ---- numbers shared by the FFmpeg filters and the CSS preview ---- */
export const SHAKE = { zoom: 1.05, f1: 1.3, f2: 3.7, f3: 1.7, f4: 2.9 }; // the frame is 5 % bigger, so the wobble never shows an edge
export const PUSH_MAX = 0.12;      // slow zoom: up to 12 % closer at the end of the clip
export const OPEN_ZOOM = { from: 1.14, seconds: 0.6 };
export const FADE_SECONDS = 0.5;
export const FLASH_SECONDS = 0.28;
export const FLICKER = { amount: 0.05, f1: 11, f2: 3.1 };
export const CHROMA_MAX = 0.006;    // of the frame width
export const LETTERBOX_MAX = 0.14;  // of the frame height, each bar

export const LEAK = { speed: 0.36, x1: 0.7, y1: 0.55, opacity: 0.6 }; // light leak: a colour-to-black gradient from the top-left corner that turns slowly (radians a second) around the middle of the frame
/** The two ends of the light leak's gradient in a W x H frame at `t` seconds: its colour is full at (x0, y0) and gone at (x1, y1). */
export function leakLine(W, H, t) {
  const a = (LEAK.speed * t) % (2 * Math.PI), c = Math.cos(a), s = Math.sin(a), w2 = W / 2, h2 = H / 2;
  const turn = (x, y) => ({ x: (x - w2) * c - (y - h2) * s + w2, y: (x - w2) * s + (y - h2) * c + h2 });
  const p0 = turn(0, 0), p1 = turn(W * LEAK.x1, H * LEAK.y1);
  return { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
}
/** Glow: how wide the blurred copy is (px, for a picture `width` px wide) and how strongly it is screened on. */
export const glowOf = (amount, width) => ({ sigma: Math.max(1, width * (0.012 + 0.02 * amount)), opacity: 0.55 * amount });
/** Grain: the strength of FFmpeg's noise filter (0..255 steps, spread evenly around zero). */
export const grainStrength = (amount) => Math.max(1, Math.round(30 * amount));

/** Shake offsets in fractions of the frame, at `t` seconds. */
export function shakeAt(amount, t) {
  const a = 0.012 * amount;
  return { x: a * (Math.sin(2 * Math.PI * t * SHAKE.f1) + 0.5 * Math.sin(2 * Math.PI * t * SHAKE.f2)), y: a * (Math.sin(2 * Math.PI * t * SHAKE.f3 + 1) + 0.5 * Math.sin(2 * Math.PI * t * SHAKE.f4)) };
}
export const flickerAt = (amount, t) => FLICKER.amount * amount * Math.sin(2 * Math.PI * t * FLICKER.f1) * Math.sin(2 * Math.PI * t * FLICKER.f2);
/** Zoom factor of the picture at `t` of `duration` seconds (slow zoom + the zoom-out opening). */
export function zoomAt(e, t, duration) {
  let z = 1 + PUSH_MAX * e.push * Math.max(0, Math.min(1, t / Math.max(0.1, duration)));
  if (e.opening === 'zoom') z *= 1 + (OPEN_ZOOM.from - 1) * Math.max(0, 1 - t / OPEN_ZOOM.seconds);
  return z;
}
/** Opacity (0..1) and colour of the fade / flash cover at `t`. */
export function coverAt(e, t, duration) {
  const one = (kind, k) => (kind === 'fade' ? { color: '#000000', opacity: k } : { color: '#FFFFFF', opacity: k });
  if (e.opening === 'fade' && t < FADE_SECONDS) return one('fade', 1 - t / FADE_SECONDS);
  if (e.opening === 'flash' && t < FLASH_SECONDS) return one('flash', 1 - t / FLASH_SECONDS);
  const left = duration - t;
  if (e.ending === 'fade' && left < FADE_SECONDS) return one('fade', 1 - Math.max(0, left) / FADE_SECONDS);
  if (e.ending === 'flash' && left < FLASH_SECONDS) return one('flash', 1 - Math.max(0, left) / FLASH_SECONDS);
  return null;
}

/* ---- the colour grade as plain maths: one definition for the export and for the preview ---- */
const LUMA = { bt601: [0.299, 0.587, 0.114], bt709: [0.2126, 0.7152, 0.0722] };
const clip01 = (n) => Math.max(0, Math.min(1, n));
const GRADE_STEPS = 17;
const c1 = (n) => Math.max(-1, Math.min(1, n));

/**
 * The grade of `resolveEffects(...)` in the three steps the export runs
 * (backend/src/lib/themeFilters.js writes exactly these as FFmpeg filters):
 *
 *   1. `sepia`   a mix (0..1) towards the classic sepia matrix
 *   2. `eq`      contrast and brightness on the luma, saturation on the colour
 *   3. `tables`  one curve per channel (17 points, 0..1): gamma, split toning
 *                (teal / warm / tint in shadows, midtones, highlights) and
 *                the lifted blacks of faded film
 *
 * `matrix` is steps 1 and 2 as one colour matrix (rows R G B: three weights
 * and an offset), including the rounding FFmpeg's eq filter does, so an SVG
 * filter of `matrix` + `tables` shows the export's colours. Null = no grade.
 */
export function gradeModel(e, { luma = 'bt709' } = {}) {
  const g = e.g;
  if (!g.on) return null;
  const [KR, KG, KB] = LUMA[luma] || LUMA.bt709;
  const p = g.sepia > 0.01 ? Math.min(1, g.sepia * 0.9) : 0, q = 1 - p;
  const sep = [[q + p * 0.393, p * 0.769, p * 0.189], [p * 0.349, q + p * 0.686, p * 0.168], [p * 0.272, p * 0.534, q + p * 0.131]];
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const eq = { contrast: r3(1 + g.contrast), saturation: r3(Math.max(0, 1 + g.saturation)), brightness: r3(g.brightness) };
  eq.on = eq.contrast !== 1 || eq.saturation !== 1 || eq.brightness !== 0;
  // FFmpeg's eq works on 8-bit video-range planes with integer steps: pel = (pel * C >> 12) + B
  // (its options are single-precision floats, hence Math.fround: 0.03 acts as 0.0299999, which rounds one step lower)
  const plane = (gain, bright) => { const C = Math.trunc(Math.fround(gain) * 4096); return { gain: C / 4096, add: Math.trunc((Math.trunc(100 * Math.fround(bright) + 100) * 511) / 200) - 128 - Math.trunc(C / 32) }; };
  const y = eq.contrast !== 1 || eq.brightness !== 0 ? plane(eq.contrast, eq.brightness) : { gain: 1, add: 0 };
  const uv = eq.saturation !== 1 ? plane(eq.saturation, 0) : { gain: 1, add: 0 };
  const c = y.gain, sat = uv.gain;
  const k = (16 * c + y.add - 16) / 219;                 // what is added to the luma, in 0..1
  const d = (128 * sat + uv.add - 128) / 224;            // the small step both colour planes take
  const off = [k + 2 * (1 - KR) * d, k - (2 * KB * (1 - KB) / KG + 2 * KR * (1 - KR) / KG) * d, k + 2 * (1 - KB) * d];
  const W = [KR, KG, KB];
  const mix = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? sat : 0) + (c - sat) * W[j]));
  const matrix = [];
  for (let i = 0; i < 3; i += 1) { for (let j = 0; j < 3; j += 1) matrix.push(mix[i][0] * sep[0][j] + mix[i][1] * sep[1][j] + mix[i][2] * sep[2][j]); matrix.push(off[i]); }
  // per channel: gamma, then shadows / midtones / highlights, then the lifted blacks
  const bal = {
    r: [c1(-0.25 * g.teal), c1(0.22 * g.warmth + 0.08 * g.tint), c1(0.18 * g.teal + 0.08 * g.warmth)],
    g: [c1(0.05 * g.teal), c1(-0.2 * g.tint), 0],
    b: [c1(0.2 * g.teal), c1(-0.22 * g.warmth + 0.08 * g.tint), c1(-0.18 * g.teal - 0.08 * g.warmth)],
  };
  const lift = g.fade > 0.01 ? Math.min(0.3, 0.13 * g.fade) : 0;
  const gamma = 1 / (1 + g.gamma);
  const curve = ([s, m, h]) => Array.from({ length: GRADE_STEPS }, (_, i) => {
    let v = Math.pow(i / (GRADE_STEPS - 1), gamma);
    const A = 4, B = 0.333, K = 0.7;
    v = clip01(v + s * clip01((B - v) * A + 0.5) * K + m * clip01((v - B) * A + 0.5) * clip01((1 - v - B) * A + 0.5) * K + h * clip01((v + B - 1) * A + 0.5) * K);
    return r3(lift + (1 - lift) * v);
  });
  const tables = { r: curve(bal.r), g: curve(bal.g), b: curve(bal.b) };
  const curved = ['r', 'g', 'b'].some((ch) => tables[ch].some((v, i) => Math.abs(v - i / (GRADE_STEPS - 1)) > 0.0015));
  return { sepia: p, sepiaMatrix: sep, eq, matrix: matrix.map((n) => Math.round(n * 10000) / 10000), tables, curved };
}

/** How much light the vignette leaves at `r` (1 = the edge of the frame, 1.41 = its corners): FFmpeg's cos^4 falloff. */
export const vignetteAt = (amount, r) => Math.pow(Math.cos(Math.min(Math.PI / 2, (0.25 + 0.7 * amount) * 0.52 * r)), 4);

/**
 * What the editor draws for the effects at `t` seconds: the `filter` and
 * `transform` of the picture, the colour `grade` (see gradeModel; drawn as the
 * SVG filter #cf-grade), and the overlay layers ({ key, style }) to stack
 * above the picture, in order.
 */
export function cssLook(effects, t, duration) {
  const e = resolveEffects(effects);
  const g = e.g;
  const filters = [];
  const layers = [];
  const grade = e.duotone ? null : gradeModel(e);
  if (e.duotone) filters.push('url(#cf-duotone)');
  else if (grade) filters.push('url(#cf-grade)');
  if (e.flicker > 0 && !e.duotone) filters.push(`brightness(${(1 + flickerAt(e.flicker, t) * 2).toFixed(3)})`);
  if (e.chroma > 0.01 && !e.duotone) filters.push('url(#cf-chroma)');
  if (e.glow > 0.01) filters.push('url(#cf-glow)');
  const z = zoomAt(e, t, duration) * (e.shake > 0.001 ? SHAKE.zoom : 1);
  const s = e.shake > 0.001 ? shakeAt(e.shake, t) : { x: 0, y: 0 };
  const transform = z > 1.0005 || s.x || s.y ? `translate(${(s.x * 100).toFixed(3)}%, ${(s.y * 100).toFixed(3)}%) scale(${z.toFixed(4)})` : undefined;
  if (e.vignette > 0.01) {
    const stops = Array.from({ length: 9 }, (_, i) => `rgba(0,0,0,${(1 - vignetteAt(e.vignette, (i / 8) * Math.SQRT2)).toFixed(3)}) ${(i * 12.5).toFixed(1)}%`);
    layers.push({ key: 'vignette', style: { background: `radial-gradient(ellipse 70.71% 70.71% at 50% 50%, ${stops.join(', ')})` } });
  }
  if (e.leak > 0.01) layers.push({ key: 'leak', leak: { color: e.leakColor, t }, style: { opacity: LEAK.opacity * e.leak, mixBlendMode: 'screen' } });
  // noise centred on mid grey, laid on with "overlay": about the same spread as the export's noise on a mid-tone
  if (e.grain > 0.01) layers.push({ key: 'grain', grain: true, style: { opacity: Math.min(0.7, 0.38 * e.grain), mixBlendMode: 'overlay', backgroundPosition: `${Math.round((t * 977) % 120)}px ${Math.round((t * 613) % 120)}px` } });
  const bars = e.letterbox > 0.001 ? LETTERBOX_MAX * e.letterbox : 0;
  const cover = coverAt(e, t, duration);
  return { e, grade, filter: filters.length ? filters.join(' ') : undefined, transform, layers, bars, cover };
}
