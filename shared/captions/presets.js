import { STYLE_KEYS, DESIGN_KEYS, DEFAULT_CAPTION_STYLE } from './style.js';

/**
 * Ready-made caption designs. A preset is a complete caption style (the same
 * fields the API validates), so applying one is a single settings change.
 * Fonts named here are the ones shipped in shared/fonts.
 */
const base = { bold: true, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', position: 'bottom', background: false, outline: true, safeZones: true, avoidFaces: true };

export const CAPTION_PRESETS = [
  { id: 'word-highlight', name: 'Word highlight', style: { ...base, animation: 'highlight', font: 'Poppins', fontSize: 54, maxWordsPerLine: 4, outlineWidth: 0.08 } },
  { id: 'karaoke', name: 'Karaoke', style: { ...base, animation: 'karaoke', font: 'Poppins', fontSize: 56, maxWordsPerLine: 4, outlineWidth: 0.08 } },
  { id: 'bold-center', name: 'Bold centre', style: { ...base, animation: 'pop', font: 'Anton', fontSize: 96, uppercase: true, position: 'center', maxWordsPerLine: 2, highlightColor: '#FFE600', outlineWidth: 0.07, shadow: 0.05 } },
  { id: 'minimal', name: 'Minimal subtitles', style: { ...base, animation: 'none', font: 'Lato', fontSize: 40, bold: false, outline: false, shadow: 0.05, maxWordsPerLine: 6 } },
  { id: 'highlight-box', name: 'Highlight box', style: { ...base, animation: 'pill', font: 'Poppins', fontSize: 54, outline: false, shadow: 0.04, highlightColor: '#7C3AED', maxWordsPerLine: 4 } },
  { id: 'typewriter', name: 'Typewriter', style: { ...base, animation: 'typewriter', font: 'Courier Prime', fontSize: 46, outline: false, background: true, backgroundColor: '#000000', backgroundOpacity: 0.7, borderRadius: 0.15, maxWordsPerLine: 4 } },
  { id: 'kinetic', name: 'Kinetic type', style: { ...base, animation: 'kinetic', font: 'Anton', accentFont: 'Great Vibes', fontSize: 78, uppercase: true, position: 'center', highlightColor: '#FF2A2A', outline: false, shadow: 0.03, maxWordsPerLine: 3 } },
  { id: 'magazine', name: 'Magazine', style: { ...base, animation: 'magazine', font: 'Poppins', accentFont: 'Instrument Serif', fontSize: 58, bold: false, position: 'top', align: 'left', outline: false, shadow: 0.04, highlightColor: '#F2A7C3', lineSpacing: 1.05, maxWordsPerLine: 3 } },
  { id: 'lower-third', name: 'Cinematic lower third', style: { ...base, animation: 'lowerthird', font: 'Lato', fontSize: 38, bold: false, uppercase: true, letterSpacing: 0.1, align: 'left', outline: false, shadow: 0.05, highlightColor: '#E8C27A', enter: 'fade', exit: 'fade' } },
  { id: 'storytelling', name: 'Storytelling', style: { ...base, animation: 'story', font: 'DM Serif Display', fontSize: 50, bold: false, outline: false, shadow: 0.06, lineSpacing: 1.2, maxWordsPerLine: 5 } },
  { id: 'gradient', name: 'Gradient text', style: { ...base, animation: 'pop', font: 'Archivo Black', fontSize: 70, uppercase: true, position: 'center', maxWordsPerLine: 2, fontColor: '#FFE14D', highlightColor: '#FFFFFF', gradient: true, gradientColor: '#FF4D9D', outlineWidth: 0.06, enter: 'rise' } },
  { id: 'keyword-emphasis', name: 'Keyword emphasis', style: { ...base, animation: 'emphasis', font: 'Poppins', accentFont: 'DM Serif Display', fontSize: 52, maxWordsPerLine: 4, outlineWidth: 0.07, highlightColor: '#FFD400' } },
];

/** Only the style fields, in a fixed shape (so presets compare and save cleanly). */
export function pickStyle(style = {}) {
  const out = {};
  for (const f of STYLE_KEYS) if (style[f] !== undefined && style[f] !== null) out[f] = style[f];
  return out;
}

export function sameStyle(a, b) {
  const x = pickStyle(a), y = pickStyle(b);
  return STYLE_KEYS.every((f) => (f === 'uppercase' ? Boolean(x[f]) === Boolean(y[f]) : String(x[f] ?? '').toUpperCase() === String(y[f] ?? '').toUpperCase()));
}

/**
 * A style that replaces another one completely: every field the new style
 * leaves out is set to null, which the API reads as "back to the default".
 * Used when a preset or a theme is applied, so nothing of the old look stays.
 */
export function replaceStyle(next) {
  const out = {};
  for (const f of STYLE_KEYS) {
    if (next[f] !== undefined && next[f] !== null) out[f] = next[f];
    else if (DESIGN_KEYS.includes(f) || f === 'font') out[f] = null;
    else out[f] = f === 'uppercase' ? false : DEFAULT_CAPTION_STYLE[f];
  }
  return out;
}
