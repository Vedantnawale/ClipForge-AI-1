/**
 * What a caption plan looks like at one moment. The export does not use this
 * (libass animates from the tags `ass.js` writes); the editor's preview does,
 * and every formula here is the counterpart of a tag written there:
 * all moves are linear and timed from the start of the block.
 */
const clamp01 = (n) => Math.max(0, Math.min(1, n));
const POP_PEAK = 0.48; // the bounce: 70 % → 118 % → 100 %
export const POP = { from: 0.7, peak: 1.18, at: POP_PEAK };
export const POST_FADE_MS = 120;
export const ZOOM_FROM = 0.85;

/** State of a block `t` seconds on the clip's clock, or null when it is not on screen. */
export function blockStateAt(block, t) {
  if (!(t >= block.start && t < block.end)) return null;
  const tr = (t - block.start) * 1000;
  const D = block.dur;
  const { enter, exit } = block;
  const p = enter.ms ? clamp01(tr / enter.ms) : 1;
  const q = exit.ms ? clamp01((tr - (D - exit.ms)) / exit.ms) : 0;
  const st = { tr, opacity: 1, dx: 0, dy: 0, scale: 1, blur: 0 };
  if (enter.type !== 'none') st.opacity *= p;
  if (exit.type !== 'none') st.opacity *= 1 - q;
  const d = block.shift;
  if (enter.type === 'rise') st.dy += d * (1 - p);
  else if (enter.type === 'drop') st.dy -= d * (1 - p);
  else if (enter.type === 'slideleft') st.dx += d * (1 - p);
  else if (enter.type === 'slideright') st.dx -= d * (1 - p);
  else if (enter.type === 'zoom') st.scale *= ZOOM_FROM + (1 - ZOOM_FROM) * p;
  else if (enter.type === 'blur') st.blur += block.blurPx * (1 - p);
  if (exit.type === 'rise') st.dy -= d * q;
  else if (exit.type === 'drop') st.dy += d * q;
  else if (exit.type === 'zoom') st.scale *= 1 - (1 - ZOOM_FROM) * q;
  else if (exit.type === 'blur') st.blur += block.blurPx * q;
  return st;
}

/** State of one word `tr` milliseconds after its block started. */
export function wordStateAt(word, tr, blurPx = 0) {
  const st = { alpha: 1, scale: 1, color: word.color, blur: 0, box: null, sweep: null };
  const spoken = tr >= word.t0;
  const a = word.appear;
  if (!spoken) st.alpha = word.pre;
  else if (a && a.ms > 0) {
    const p = clamp01((tr - word.t0) / a.ms);
    if (a.type === 'fade') st.alpha = word.pre + (1 - word.pre) * p;
    else if (a.type === 'blur') { st.alpha = word.pre + (1 - word.pre) * p; st.blur = blurPx * (1 - p); }
    else if (a.type === 'pop') st.scale = p < POP_PEAK ? POP.from + (POP.peak - POP.from) * (p / POP_PEAK) : POP.peak + (1 - POP.peak) * ((p - POP_PEAK) / (1 - POP_PEAK));
  }
  const live = spoken && tr < word.t1;
  if (word.sweep) st.sweep = spoken ? clamp01((tr - word.t0) / Math.max(10, word.t1 - word.t0)) : 0;
  else if (live && word.active) {
    if (word.active.color) st.color = word.active.color;
    if (word.active.scale && !(a?.type === 'pop' && tr < word.t0 + a.ms)) st.scale = word.active.scale;
    if (word.active.box) st.box = word.active.box;
  }
  if (spoken && tr >= word.t1 && word.post) {
    if (word.post.color) st.color = word.post.color;
    if (word.post.alpha !== undefined) st.alpha *= 1 - (1 - word.post.alpha) * clamp01((tr - word.t1) / POST_FADE_MS);
  }
  return st;
}

/** The blocks of a plan that are on screen at `t`, with their state. */
export function activeBlocks(plan, t) {
  const out = [];
  for (const block of plan?.blocks || []) {
    const state = blockStateAt(block, t);
    if (state) out.push({ block, state });
  }
  return out;
}
