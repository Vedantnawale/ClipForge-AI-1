import { BUNDLED_METRICS, SYSTEM_METRICS } from './fontMetrics.js';

/**
 * The fonts shipped in shared/fonts (all under the SIL Open Font License or
 * Apache 2.0). The export loads them through libass' `fontsdir`, the editor
 * through @font-face, so both draw the very same outlines. A caption may also
 * name a font installed on the server; those are measured with average numbers.
 */
const FALLBACK = { cssScale: 0.86, baseline: 0.8, hheaAsc: 0.93, hheaDesc: 0.24, lower: 0.56, upper: 0.66, space: 0.3 };

/** What each bundled family is good for (shown in the font picker). */
export const FONT_INFO = {
  Poppins: { kind: 'sans', note: 'Clean geometric sans. Also covers Hindi (Devanagari).' },
  'Poppins Black': { kind: 'display', note: 'The heaviest Poppins, for short loud lines.' },
  Lato: { kind: 'sans', note: 'Neutral, very readable sans.' },
  'Barlow Condensed': { kind: 'condensed', note: 'Tight, tall sans for long lines.' },
  Anton: { kind: 'display', note: 'Heavy condensed headline face.' },
  'Bebas Neue': { kind: 'display', note: 'All-caps poster face.' },
  'Archivo Black': { kind: 'display', note: 'Wide, heavy grotesque.' },
  'DM Serif Display': { kind: 'serif', note: 'High-contrast editorial serif, with italic.' },
  'Instrument Serif': { kind: 'serif', note: 'Elegant narrow serif, with italic.' },
  'Abril Fatface': { kind: 'serif', note: 'Fat magazine headline serif.' },
  Italiana: { kind: 'serif', note: 'Thin fashion-title face.' },
  'Great Vibes': { kind: 'script', note: 'Flowing calligraphy for one accent word.' },
  Kalam: { kind: 'hand', note: 'Handwriting. Also covers Hindi (Devanagari).' },
  'Permanent Marker': { kind: 'hand', note: 'Marker pen.' },
  'Special Elite': { kind: 'mono', note: 'Worn typewriter.' },
  'Courier Prime': { kind: 'mono', note: 'Screenplay typewriter.' },
  'Space Mono': { kind: 'mono', note: 'Technical monospace.' },
  Audiowide: { kind: 'tech', note: 'Rounded techno display.' },
  Michroma: { kind: 'tech', note: 'Wide sci-fi display.' },
  Monoton: { kind: 'tech', note: 'Neon-tube lettering. Large sizes only.' },
  Righteous: { kind: 'retro', note: 'Seventies display.' },
  VT323: { kind: 'retro', note: 'Old terminal pixels.' },
};

export const BUNDLED_FONTS = Object.keys(BUNDLED_METRICS).sort((a, b) => a.localeCompare(b));
export const isBundled = (name) => Object.prototype.hasOwnProperty.call(BUNDLED_METRICS, name);

export function fontMetrics(name) {
  return BUNDLED_METRICS[name] || SYSTEM_METRICS[name] || FALLBACK;
}

/** The files of a bundled family: [{ file, weight, italic }] (empty for a system font). */
export const fontFiles = (name) => BUNDLED_METRICS[name]?.files || [];

/** Whether the family has a real bold cut (a system font is trusted to have one). A faux bold is never asked for: it looks different in libass and in a browser. */
export function hasBold(name) {
  const files = fontFiles(name);
  return files.length ? files.some((f) => f.weight >= 600 && !f.italic) && files.some((f) => f.weight < 600) : true;
}
export function hasItalic(name) {
  const files = fontFiles(name);
  return files.length ? files.some((f) => f.italic) : true;
}

const UPPER = /\p{Lu}/u, DIGIT = /\d/, LATIN = /[\u0000-\u024f]/;

/**
 * Estimated width in px of `text` set in `font` at `size` px (the libass font
 * size, i.e. the height of the line box). Averages per letter case: good
 * enough to decide line breaks and to shrink a line that would not fit.
 */
export function textWidth(text, { font, size, spacing = 0 } = {}) {
  const m = fontMetrics(font);
  const em = size * m.cssScale;
  let units = 0, count = 0;
  for (const ch of String(text || '')) {
    count += 1;
    if (ch === ' ') units += m.space;
    else if (!LATIN.test(ch)) units += m.lower * 1.08; // Devanagari, Arabic…: shaped by the browser / HarfBuzz, close to a wide Latin letter
    else if (UPPER.test(ch) || DIGIT.test(ch)) units += m.upper;
    else units += m.lower;
  }
  return units * em + Math.max(0, count - 1) * spacing;
}
