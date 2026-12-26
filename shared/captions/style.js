import { fontMetrics, hasBold, hasItalic } from '../fonts.js';

/**
 * The caption style: every field the editor can set, its defaults, and the
 * step that turns it into pixel values for one output frame. The same resolved
 * style feeds the libass export and the live preview.
 */

/** The six looks that existed before the design system; a style that only uses these keeps its exact old export. */
export const LEGACY_ANIMATIONS = ['none', 'karaoke', 'comic', 'pill', 'pop', 'reveal'];
export const CAPTION_ANIMATIONS = [...LEGACY_ANIMATIONS, 'highlight', 'emphasis', 'typewriter', 'kinetic', 'magazine', 'story', 'lowerthird'];

export const ANIMATION_INFO = {
  none: { label: 'Classic', description: 'Plain subtitles, one block per sentence.' },
  karaoke: { label: 'Karaoke', description: 'Colour sweeps across each word as it is spoken.' },
  comic: { label: 'Comic', description: 'Bold uppercase words; the spoken word jumps out in colour.' },
  pill: { label: 'Highlight box', description: 'The spoken word sits on a coloured box.' },
  pop: { label: 'Pop', description: 'Words pop in one by one with a bounce.' },
  reveal: { label: 'Reveal', description: 'Words fade in one by one as they are spoken.' },
  highlight: { label: 'Word highlight', description: 'The whole line is on screen; the spoken word changes colour.' },
  emphasis: { label: 'Keyword emphasis', description: 'The most important word of each line is bigger, coloured and set in the accent font.' },
  typewriter: { label: 'Typewriter', description: 'Letters are typed out in step with the voice.' },
  kinetic: { label: 'Kinetic', description: 'One huge keyword per beat with small helper words around it; the side changes every beat.' },
  magazine: { label: 'Magazine', description: 'Lines stack up like a printed page: a clean sans with one italic serif word per line.' },
  story: { label: 'Storytelling', description: 'Up to three lines build up; earlier lines dim as the story moves on.' },
  lowerthird: { label: 'Lower third', description: 'A quiet film-style subtitle at the bottom left with an accent line.' },
};

export const CAPTION_POSITIONS = ['bottom', 'center', 'top'];
export const CAPTION_ALIGNS = ['left', 'center', 'right'];
export const ENTER_EFFECTS = ['none', 'fade', 'rise', 'drop', 'zoom', 'blur', 'slideleft', 'slideright'];
export const EXIT_EFFECTS = ['none', 'fade', 'rise', 'drop', 'zoom', 'blur'];
export const EFFECT_LABELS = { none: 'None', fade: 'Fade', rise: 'Rise', drop: 'Drop', zoom: 'Zoom', blur: 'Blur', slideleft: 'Slide left', slideright: 'Slide right' };

export const DEFAULT_CAPTION_STYLE = {
  fontSize: 48, position: 'bottom', background: true, outline: true, fontColor: '#FFFFFF', bold: true,
  animation: 'karaoke', highlightColor: '#FFD400', uppercase: undefined, maxWordsPerLine: 4,
};

/** Fields added by the design system. A style that sets any of them is rendered by the new engine. */
export const DESIGN_KEYS = ['italic', 'align', 'letterSpacing', 'lineSpacing', 'shadow', 'outlineWidth', 'outlineColor', 'backgroundColor', 'backgroundOpacity', 'borderRadius', 'positionY', 'safeZones', 'avoidFaces', 'speed', 'enter', 'exit', 'accentFont', 'gradient', 'gradientColor', 'depth'];

/** Every style field, in a fixed order (presets, themes and "same style?" checks use it). */
export const STYLE_KEYS = ['animation', 'font', 'fontSize', 'bold', 'fontColor', 'highlightColor', 'uppercase', 'position', 'maxWordsPerLine', 'background', 'outline', ...DESIGN_KEYS];

export function usesDesignEngine(style) {
  if (!style) return false;
  if (style.animation && !LEGACY_ANIMATIONS.includes(style.animation)) return true;
  return DESIGN_KEYS.some((k) => style[k] !== undefined && style[k] !== null);
}

/** What each animation looks like when the style leaves a field open. */
const ANIMATION_DEFAULTS = {
  none: { maxLines: 3 },
  comic: { uppercase: true, background: false, outlineWidth: 0.1, shadow: 0.05 },
  pill: { background: false, outline: false },
  kinetic: { uppercase: true, background: false, position: 'center', maxWordsPerLine: 3 },
  magazine: { background: false, outline: false, align: 'left', position: 'top', maxWordsPerLine: 3 },
  story: { background: false, maxWordsPerLine: 5 },
  lowerthird: { background: false, align: 'left', enter: 'fade', exit: 'fade', maxLines: 2, shadow: 0.04 },
  typewriter: { background: false },
  emphasis: { background: false },
  highlight: { background: false },
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const hex = (v, fallback) => (HEX.test(v || '') ? v.toUpperCase() : fallback);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback);
const SAFE_FONT = /^[\p{L}\p{N} _-]{1,60}$/u;
export const safeFont = (name, fallback) => (typeof name === 'string' && SAFE_FONT.test(name.trim()) ? name.trim() : fallback);

/** Luminance-based pick of a dark or light text colour to sit on `colour`. */
export function contrastText(colour) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour || '');
  if (!m) return '#101010';
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? '#101010' : '#FFFFFF';
}

/**
 * Instagram's own interface covers the top and bottom of a tall video: the
 * part of the frame captions should stay in, as fractions of the height.
 * Only tall frames (9:16, 4:5) have these; other shapes use the whole frame.
 */
export function safeArea(frame, on) {
  const tall = frame.height / frame.width > 1.2;
  if (!on || !tall) return { top: 0.05, bottom: 0.95, tall, on: false };
  const reel = frame.height / frame.width > 1.6;
  return { top: reel ? 0.12 : 0.08, bottom: reel ? 0.8 : 0.88, tall, on: true };
}

/**
 * Turns a stored caption style into the concrete values for one frame:
 * sizes in px of that frame, colours in #RRGGBB, times in milliseconds.
 */
export function resolveStyle(style = {}, frame, defaultFont = 'DejaVu Sans') {
  const raw = { ...DEFAULT_CAPTION_STYLE, ...(style || {}) };
  const animation = CAPTION_ANIMATIONS.includes(raw.animation) ? raw.animation : 'none';
  const s = { ...ANIMATION_DEFAULTS[animation] };
  for (const [k, v] of Object.entries(style || {})) if (v !== undefined && v !== null) s[k] = v;
  const pick = (k) => (s[k] !== undefined ? s[k] : DEFAULT_CAPTION_STYLE[k]);
  const { width: W, height: H } = frame;
  const px = clamp(Math.round(num(pick('fontSize'), 48) * (H / 1280)), 12, Math.round(H * 0.2));
  const font = safeFont(s.font, defaultFont);
  const accentFont = safeFont(s.accentFont, font);
  const color = hex(pick('fontColor'), '#FFFFFF');
  const highlight = hex(pick('highlightColor'), '#FFD400');
  const outlineOn = pick('outline') !== false;
  const outlineK = s.outlineWidth !== undefined ? clamp(num(s.outlineWidth, 0.07), 0, 0.3) : 0.07;
  const boxOn = Boolean(pick('background'));
  const speed = clamp(num(s.speed, 1), 0.4, 3);
  const ms = (n) => Math.max(1, Math.round(n / speed));
  const enter = ENTER_EFFECTS.includes(s.enter) ? s.enter : 'none';
  const exit = EXIT_EFFECTS.includes(s.exit) ? s.exit : 'none';
  const safe = safeArea(frame, Boolean(s.safeZones));
  const position = CAPTION_POSITIONS.includes(pick('position')) ? pick('position') : 'bottom';
  const posY = s.positionY !== undefined ? clamp(num(s.positionY, 0.5), 0.03, 0.97) : null;
  const edge = safe.on ? null : 0.08; // the old 8 % margin when the safe zones are off
  let anchorY, valign;
  if (posY !== null) { anchorY = clamp(posY, safe.top, safe.bottom) * H; valign = 'middle'; }
  else if (position === 'top') { anchorY = (edge ?? safe.top) * H; valign = 'top'; }
  else if (position === 'center') { anchorY = ((safe.top + safe.bottom) / 2) * H; valign = 'middle'; }
  else { anchorY = (edge !== null ? 1 - edge : safe.bottom) * H; valign = 'bottom'; }
  const align = CAPTION_ALIGNS.includes(s.align) ? s.align : 'center';
  const marginX = Math.round(W * 0.07);
  return {
    animation, font, accentFont, px,
    bold: pick('bold') !== false && hasBold(font),
    italic: Boolean(s.italic) && hasItalic(font),
    uppercase: typeof s.uppercase === 'boolean' ? s.uppercase : false,
    color, highlight,
    align, valign, anchorY, marginX,
    x: align === 'left' ? marginX : align === 'right' ? W - marginX : Math.round(W / 2),
    maxWidth: W - marginX * 2,
    spacing: Math.round(clamp(num(s.letterSpacing, 0), -0.1, 0.6) * px * 100) / 100, // stored in em
    lineSpacing: clamp(num(s.lineSpacing, 1.12), 0.8, 2.2),
    outline: outlineOn ? Math.max(1, Math.round(px * outlineK)) : 0,
    outlineColor: hex(s.outlineColor, '#000000'),
    shadow: Math.round(clamp(num(s.shadow, 0), 0, 0.3) * px),
    box: boxOn ? { color: hex(s.backgroundColor, '#000000'), alpha: clamp(num(s.backgroundOpacity, 0.55), 0, 1), radius: clamp(num(s.borderRadius, 0.25), 0, 1), pad: Math.max(2, Math.round(px * 0.14)) } : null,
    maxWords: clamp(Math.round(num(pick('maxWordsPerLine'), 4)), 1, 8),
    maxLines: s.maxLines || 2,
    enter: { type: enter, ms: enter === 'none' ? 0 : ms(240) },
    exit: { type: exit, ms: exit === 'none' ? 0 : ms(200) },
    ms,
    gradient: s.gradient && animation !== 'karaoke' ? { from: color, to: hex(s.gradientColor, highlight) } : null,
    behind: s.depth === 'behind',
    avoidFaces: Boolean(s.avoidFaces),
    safe,
    metrics: fontMetrics(font),
  };
}
