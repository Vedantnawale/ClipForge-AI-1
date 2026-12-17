/**
 * Ready-made caption looks for the clip editor. A preset is a complete
 * `captionStyle` (the same fields the API validates), so applying one is a
 * single settings change. The user's own presets are kept in this browser's
 * local storage; they are not sent to the server.
 */
export const CAPTION_PRESETS = [
  { id: 'classic', name: 'Classic', style: { animation: 'none', fontSize: 44, position: 'bottom', background: true, outline: false, bold: false, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 6 } },
  { id: 'karaoke', name: 'Karaoke', style: { animation: 'karaoke', fontSize: 56, position: 'bottom', background: false, outline: true, bold: true, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 4 } },
  { id: 'comic', name: 'Bold comic', style: { animation: 'comic', fontSize: 72, position: 'center', background: false, outline: true, bold: true, uppercase: true, fontColor: '#FFFFFF', highlightColor: '#22E06B', maxWordsPerLine: 3 } },
  { id: 'pill', name: 'Pill', style: { animation: 'pill', fontSize: 54, position: 'bottom', background: false, outline: false, bold: true, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#7C3AED', maxWordsPerLine: 4 } },
  { id: 'oneword', name: 'One word', style: { animation: 'pop', fontSize: 84, position: 'center', background: false, outline: true, bold: true, uppercase: true, fontColor: '#FFFFFF', highlightColor: '#FF4D4D', maxWordsPerLine: 1 } },
  { id: 'reveal', name: 'Soft reveal', style: { animation: 'reveal', fontSize: 48, position: 'bottom', background: true, outline: false, bold: false, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 5 } },
];

const KEY = 'clipforge.captionPresets';
const FIELDS = ['animation', 'fontSize', 'position', 'background', 'outline', 'bold', 'uppercase', 'fontColor', 'highlightColor', 'maxWordsPerLine'];

/** Only the style fields, in a fixed shape (so presets compare and save cleanly). */
export function pickStyle(style = {}) {
  const out = {};
  for (const f of FIELDS) if (style[f] !== undefined) out[f] = style[f];
  return out;
}

export function sameStyle(a, b) {
  const x = pickStyle(a), y = pickStyle(b);
  return FIELDS.every((f) => (f === 'uppercase' ? Boolean(x[f]) === Boolean(y[f]) : String(x[f] ?? '').toUpperCase() === String(y[f] ?? '').toUpperCase()));
}

export function loadCustomPresets() {
  try {
    const list = JSON.parse(window.localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter((p) => p && p.id && p.name && p.style) : [];
  } catch { return []; }
}

export function saveCustomPresets(list) {
  try { window.localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage full or blocked: presets stay for this visit only */ }
}
