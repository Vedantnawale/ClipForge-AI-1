/**
 * Mirror of backend word chunking (lib/words.js + captions.buildWordChunks)
 * so the editor preview animates the same groups the export will show.
 */
export const CAPTION_ANIMATIONS = ['karaoke', 'comic', 'pill', 'pop', 'reveal', 'none'];
export const ANIMATION_INFO = {
  none: { label: 'Classic', description: 'Plain subtitles, one line per sentence.' },
  karaoke: { label: 'Karaoke', description: 'Colour sweeps across each word as it is spoken.' },
  comic: { label: 'Comic', description: 'Bold uppercase words; the spoken word jumps out in colour.' },
  pill: { label: 'Pill', description: 'The spoken word sits on a coloured pill.' },
  pop: { label: 'Pop', description: 'Words pop in one by one with a bounce.' },
  reveal: { label: 'Reveal', description: 'Words fade in one by one as they are spoken.' },
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const round3 = (n) => Math.round(n * 1000) / 1000;

export function distributeWords(text, start, end) {
  const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const total = tokens.reduce((a, t) => a + Math.max(1, t.length) + 0.5, 0);
  const span = Math.max(0.2, end - start);
  let cursor = start;
  return tokens.map((t) => {
    const dur = ((Math.max(1, t.length) + 0.5) / total) * span;
    const w = { start: round3(cursor), end: round3(Math.min(end, cursor + dur)), text: t };
    cursor += dur;
    return w;
  });
}

export function ensureWords(caption) {
  const { start, end, text } = caption;
  const match = Array.isArray(caption.words) && caption.words.length && norm(caption.words.map((w) => w.text).join('')) === norm(text);
  let words = match ? caption.words.map((w) => ({ start: Number(w.start), end: Number(w.end), text: String(w.text).trim() })) : distributeWords(text, start, end);
  words = words.filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    w.start = Math.max(start, Math.min(end, w.start));
    w.end = Math.max(w.start + 0.05, Math.min(end, w.end));
    if (i > 0 && w.start < words[i - 1].end) w.start = words[i - 1].end;
    if (w.end <= w.start) w.end = Math.min(end, w.start + 0.05);
  }
  return words;
}

export function groupLines(words, { maxChars = 28, maxWords = 5 } = {}) {
  const lines = [];
  let cur = [];
  let len = 0;
  for (const w of words) {
    const add = w.text.length + (cur.length ? 1 : 0);
    if (cur.length && (len + add > maxChars || cur.length >= maxWords)) { lines.push(cur); cur = []; len = 0; }
    cur.push(w);
    len += add;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

/** captions on any timeline -> chunks on the same timeline */
export function buildWordChunks(captions, { maxChars = 26, maxWords = 4 } = {}) {
  const chunks = [];
  const sorted = (captions || []).filter((c) => c && c.end > c.start && String(c.text || '').trim()).sort((a, b) => a.start - b.start);
  for (const c of sorted) {
    const words = ensureWords(c);
    for (const line of groupLines(words, { maxChars, maxWords })) chunks.push({ start: line[0].start, words: line, captionEnd: c.end });
  }
  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    const last = ch.words[ch.words.length - 1];
    const next = chunks[i + 1];
    let end = next ? Math.min(next.start, last.end + 1.0) : Math.max(last.end, Math.min(ch.captionEnd, last.end + 1.0));
    if (end - ch.start < 0.3) end = ch.start + 0.3;
    if (next && end > next.start) next.start = Math.max(next.start, end);
    ch.end = end;
    delete ch.captionEnd;
  }
  return chunks;
}

/** Same character budget the backend uses for a given output width + font size. */
export function maxCharsFor(width, height, fontSize, uppercase) {
  const px = Math.max(12, Math.min(140, Math.round((fontSize ?? 48) * (height / 1280))));
  const charWidth = px * (uppercase ? 0.66 : 0.56);
  return Math.max(10, Math.floor((width * 0.86) / charWidth));
}
