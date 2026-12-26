import { textWidth } from '../fonts.js';
import { POP, POST_FADE_MS, ZOOM_FROM } from './state.js';

/**
 * Writes a caption plan (see plan.js) as libass styles and events. Every line
 * of a block is one event placed with \pos; what moves is written as \t
 * transforms timed from the start of the event, so one event carries the whole
 * life of its line. Returns `{ styles, front, back }`: `back` holds the events
 * of lines that go behind the picture card of a "card" scene.
 */
const pad2 = (n) => String(n).padStart(2, '0');
export function assTime(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  return `${Math.floor(cs / 360000)}:${pad2(Math.floor(cs / 6000) % 60)}:${pad2(Math.floor(cs / 100) % 60)}.${pad2(cs % 100)}`;
}

const rgb = (hex) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '') || [0, 'FF', 'FF', 'FF']; return [m[1], m[2], m[3]]; };
/** Style colour &HAABBGGRR. */
const styleColour = (hex, alpha = '00') => { const [r, g, b] = rgb(hex); return `&H${alpha}${b}${g}${r}`.toUpperCase(); };
/** Override-tag colour &HBBGGRR&. */
const tagColour = (hex) => { const [r, g, b] = rgb(hex); return `&H${b}${g}${r}&`.toUpperCase(); };
/** Override-tag alpha for an opacity 0..1 (libass alpha is "how see-through"). */
const tagAlpha = (opacity) => `&H${Math.round(255 * (1 - Math.max(0, Math.min(1, opacity)))).toString(16).padStart(2, '0').toUpperCase()}&`;
const mix = (a, b, k) => { const x = rgb(a).map((h) => parseInt(h, 16)), y = rgb(b).map((h) => parseInt(h, 16)); return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`; };

export function escapeAssText(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, '\\N');
}

const AN = { left: 4, center: 5, right: 6 };
const GRADIENT_BANDS = 6;

/** The \pos or \move of a line plus the block's fade. */
function placement(block, line) {
  const { enter, exit, shift: d, dur: D } = block;
  const x = block.x, y = line.y;
  const from = { rise: [0, d], drop: [0, -d], slideleft: [d, 0], slideright: [-d, 0] }[enter.type];
  const to = { rise: [0, -d], drop: [0, d] }[exit.type];
  let pos = `\\pos(${x},${y})`;
  if (from) pos = `\\move(${x + from[0]},${y + from[1]},${x},${y},0,${enter.ms})`;
  else if (to) pos = `\\move(${x},${y},${x + to[0]},${y + to[1]},${Math.max(0, D - exit.ms)},${D})`;
  const fi = enter.type === 'none' ? 0 : enter.ms, fo = exit.type === 'none' ? 0 : exit.ms;
  return `\\an${AN[block.align] || 5}${pos}${fi || fo ? `\\fad(${fi},${fo})` : ''}`;
}

/** Tags every run of a block starts with: the block's own zoom / blur in and out. */
function blockTags(block) {
  const { enter, exit, dur: D, blurPx } = block;
  const z = Math.round(ZOOM_FROM * 100);
  let out = '';
  if (enter.type === 'zoom') out += `\\fscx${z}\\fscy${z}\\t(0,${enter.ms},\\fscx100\\fscy100)`;
  if (enter.type === 'blur') out += `\\blur${blurPx}\\t(0,${enter.ms},\\blur0)`;
  if (exit.type === 'zoom') out += `\\t(${Math.max(0, D - exit.ms)},${D},\\fscx${z}\\fscy${z})`;
  if (exit.type === 'blur') out += `\\t(${Math.max(0, D - exit.ms)},${D},\\blur${blurPx})`;
  return out;
}

/** The override tags of one word: what differs from the style, then its timed changes. */
function wordTags(word, S, block, { baseColour, karaoke }) {
  let t = '\\r';
  if (word.font !== S.font) t += `\\fn${word.font}`;
  if (word.size !== S.px) t += `\\fs${word.size}`;
  if (word.bold !== S.bold) t += `\\b${word.bold ? 1 : 0}`;
  if (word.italic !== S.italic) t += `\\i${word.italic ? 1 : 0}`;
  const colour = word.color === S.color ? baseColour : word.color;
  if (!karaoke && colour !== S.color) t += `\\1c${tagColour(colour)}`;
  t += blockTags(block);
  const { t0, t1 } = word;
  const a = word.appear;
  if (word.pre < 1) {
    t += `\\alpha${tagAlpha(word.pre)}`;
    if (a?.type === 'fade' || a?.type === 'blur') {
      if (a.type === 'blur') t += `\\blur${block.blurPx}`;
      t += `\\t(${t0},${t0 + a.ms},\\alpha&H00&${a.type === 'blur' ? '\\blur0' : ''})`;
    } else t += `\\t(${t0},${t0 + 1},\\alpha&H00&)`;
  }
  if (a?.type === 'pop') {
    const mid = t0 + Math.round(a.ms * POP.at), pc = (n) => Math.round(n * 100);
    t += `\\fscx${pc(POP.from)}\\fscy${pc(POP.from)}\\t(${t0},${mid},\\fscx${pc(POP.peak)}\\fscy${pc(POP.peak)})\\t(${mid},${t0 + a.ms},\\fscx100\\fscy100)`;
  }
  const act = word.active;
  if (act && !word.sweep) {
    let on = '', off = '';
    if (act.color) { on += `\\1c${tagColour(act.color)}`; off += `\\1c${tagColour(word.post?.color || colour)}`; }
    if (act.scale) {
      const pc = Math.round(act.scale * 100);
      // a popping word reaches its spoken size when the bounce is over
      if (a?.type === 'pop') t += `\\t(${t0 + a.ms},${t0 + a.ms + 1},\\fscx${pc}\\fscy${pc})`; else on += `\\fscx${pc}\\fscy${pc}`;
      off += '\\fscx100\\fscy100';
    }
    if (act.box) {
      on += `\\3c${tagColour(act.box)}\\xbord${Math.round(word.size * 0.3)}\\ybord${Math.round(word.size * 0.16)}\\shad0`;
      off += `\\3c${tagColour(S.outlineColor)}\\bord${S.outline}\\shad${S.shadow}`;
    }
    if (on) t += `\\t(${t0},${t0 + 1},${on})`;
    if (off && t1 < block.dur) t += `\\t(${t1},${t1 + 1},${off})`;
  } else if (word.post?.color && t1 < block.dur) t += `\\t(${t1},${t1 + 1},\\1c${tagColour(word.post.color)})`;
  if (word.post?.alpha !== undefined && t1 < block.dur) t += `\\t(${t1},${t1 + POST_FADE_MS},\\alpha${tagAlpha(word.post.alpha)})`;
  return t;
}

/** The text of one line: a run per word. */
function lineBody(line, S, block, opts) {
  const karaoke = line.words.some((w) => w.sweep);
  let out = '';
  let clock = 0; // karaoke fills are timed one after the other from the start of the event
  line.words.forEach((w, i) => {
    let tags = wordTags(w, S, block, { ...opts, karaoke });
    if (karaoke) {
      if (w.t0 > clock + 9) tags = `\\k${Math.round((w.t0 - clock) / 10)}}{${tags}`;
      const cs = Math.max(1, Math.round((w.t1 - w.t0) / 10));
      tags += `\\kf${cs}`;
      clock = w.t0 + cs * 10;
    }
    out += `{${tags}}${escapeAssText(w.text)}${w.space && i < line.words.length - 1 ? ' ' : ''}`;
  });
  return { text: out, style: karaoke ? 'CapK' : 'Cap' };
}

/** Estimated width of a line in px (the same estimate the plan used to fit it). */
function measure(line, S) {
  return line.words.reduce((sum, w, i) => sum + textWidth(w.text + (w.space && i < line.words.length - 1 ? ' ' : ''), { font: w.font, size: w.size, spacing: S.spacing }), 0);
}

/** A rounded rectangle as an ASS drawing (corner radius r). */
export function roundedRect(w, h, r) {
  const q = Math.max(0, Math.min(r, w / 2, h / 2));
  if (q < 1) return `m 0 0 l ${w} 0 ${w} ${h} 0 ${h}`;
  return `m ${q} 0 l ${w - q} 0 b ${w} 0 ${w} 0 ${w} ${q} l ${w} ${h - q} b ${w} ${h} ${w} ${h} ${w - q} ${h} l ${q} ${h} b 0 ${h} 0 ${h} 0 ${h - q} l 0 ${q} b 0 0 0 0 ${q} 0`;
}

/** Where a line's background box sits: used by the export and, for the same shape, by the preview. */
export function boxRect(block, line, S, width) {
  const padX = Math.round(S.px * 0.38), h = Math.round(line.h * 0.98);
  const w = Math.round(width + padX * 2);
  const x = block.align === 'left' ? block.x - padX : block.align === 'right' ? block.x + padX - w : block.x - w / 2;
  return { x: Math.round(x), y: Math.round(line.y - h / 2), w, h, r: Math.round((h / 2) * block.box.radius) };
}

export function planToAss(plan) {
  const S = plan.style;
  const { width: W } = plan.frame;
  const b = S.bold ? -1 : 0, i = S.italic ? -1 : 0;
  const style = (name, primary, secondary) => `Style: ${name},${S.font},${S.px},${styleColour(primary)},${styleColour(secondary)},${styleColour(S.outlineColor)},&H80000000,${b},${i},0,0,100,100,${S.spacing},0,1,${S.outline},${S.shadow},5,0,0,0,1`;
  const styles = [style('Cap', S.color, S.color), style('CapK', S.highlight, S.color), `Style: CapShape,${S.font},20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`];
  const out = { styles, front: [], back: [] };
  for (const block of plan.blocks) {
    const span = `${assTime(block.start)},${assTime(block.end)}`;
    const fade = () => { const fi = block.enter.type === 'none' ? 0 : block.enter.ms, fo = block.exit.type === 'none' ? 0 : block.exit.ms; return fi || fo ? `\\fad(${fi},${fo})` : ''; };
    const shape = (list, x, y, colour, opacity, path) => list.push(`Dialogue: 0,${span},CapShape,,0,0,0,,{\\an7\\pos(${x},${y})\\1c${tagColour(colour)}\\1a${tagAlpha(opacity)}${fade()}\\p1}${path}{\\p0}`);
    for (const d of block.decor) shape(out.front, d.x, d.y, d.color, 1, roundedRect(d.w, d.h, 0));
    for (const line of block.lines) {
      const list = line.layer === 'back' ? out.back : out.front;
      if (block.box) { const r = boxRect(block, line, S, measure(line, S)); shape(list, r.x, r.y, block.box.color, block.box.alpha, roundedRect(r.w, r.h, r.r)); }
      const place = placement(block, line);
      if (block.gradient && !line.words.some((w) => w.sweep)) {
        const top = line.y - line.size / 2, band = line.size / GRADIENT_BANDS;
        for (let k = 0; k < GRADIENT_BANDS; k += 1) {
          const { text, style: st } = lineBody(line, S, block, { baseColour: mix(block.gradient.from, block.gradient.to, k / (GRADIENT_BANDS - 1)) });
          const y0 = k === 0 ? top - line.size : top + band * k, y1 = k === GRADIENT_BANDS - 1 ? top + line.size * 2 : top + band * (k + 1);
          list.push(`Dialogue: 1,${span},${st},,0,0,0,,{${place}\\clip(0,${Math.round(y0)},${W},${Math.round(y1)})}${text}`);
        }
      } else {
        const { text, style: st } = lineBody(line, S, block, { baseColour: S.color });
        list.push(`Dialogue: 1,${span},${st},,0,0,0,,{${place}}${text}`);
      }
    }
  }
  return out;
}

export const ASS_EVENT_FORMAT = 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';
export const ASS_STYLE_FORMAT = 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding';

/** A whole ASS document from style lines and event lines. */
export function assDocument({ width, height }, styles, events) {
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${width}`, `PlayResY: ${height}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '', '[V4+ Styles]', ASS_STYLE_FORMAT, ...styles, '', '[Events]', ASS_EVENT_FORMAT, ...events].join('\n') + '\n';
}
