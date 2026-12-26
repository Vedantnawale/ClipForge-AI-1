/**
 * Ready-made caption looks for the clip editor. A preset is a complete
 * `captionStyle` (the same fields the API validates), so applying one is a
 * single settings change. The user's own presets are kept in this browser's
 * local storage; they are not sent to the server.
 */
import { CAPTION_PRESETS as DESIGN_PRESETS } from '../../../shared/captions/presets.js';

export { pickStyle, sameStyle, replaceStyle } from '../../../shared/captions/presets.js';

/** The six looks the editor always had; they keep their exact old export. */
export const CLASSIC_PRESETS = [
  { id: 'classic', name: 'Classic', style: { animation: 'none', fontSize: 44, position: 'bottom', background: true, outline: false, bold: false, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 6 } },
  { id: 'karaoke-classic', name: 'Karaoke (classic)', style: { animation: 'karaoke', fontSize: 56, position: 'bottom', background: false, outline: true, bold: true, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 4 } },
  { id: 'comic', name: 'Bold comic', style: { animation: 'comic', fontSize: 72, position: 'center', background: false, outline: true, bold: true, uppercase: true, fontColor: '#FFFFFF', highlightColor: '#22E06B', maxWordsPerLine: 3 } },
  { id: 'pill', name: 'Pill', style: { animation: 'pill', fontSize: 54, position: 'bottom', background: false, outline: false, bold: true, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#7C3AED', maxWordsPerLine: 4 } },
  { id: 'oneword', name: 'One word', style: { animation: 'pop', fontSize: 84, position: 'center', background: false, outline: true, bold: true, uppercase: true, fontColor: '#FFFFFF', highlightColor: '#FF4D4D', maxWordsPerLine: 1 } },
  { id: 'reveal', name: 'Soft reveal', style: { animation: 'reveal', fontSize: 48, position: 'bottom', background: true, outline: false, bold: false, uppercase: false, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 5 } },
];
/** The twelve caption designs of the design system (shared with the server). */
export const CAPTION_PRESETS = DESIGN_PRESETS;

const KEY = 'clipforge.captionPresets';

export function loadCustomPresets() {
  try {
    const list = JSON.parse(window.localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter((p) => p && p.id && p.name && p.style) : [];
  } catch { return []; }
}

export function saveCustomPresets(list) {
  try { window.localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage full or blocked: presets stay for this visit only */ }
}
