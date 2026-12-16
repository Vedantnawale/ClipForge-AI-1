import { round3 } from './time.js';

/**
 * Word-timing helpers for animated captions.
 *
 * A caption is { start, end, text, words?: [{ start, end, text }] }. When the
 * caption has word timings that still match its text, they are used; when the
 * text was edited (or the model gave no word timings) the words are laid out
 * proportionally to their length across the caption window. The animation is
 * then still correct in order and overall timing, just not sample-accurate.
 */

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

export function tokenizeWords(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean);
}

export function wordsMatchText(words, text) {
  if (!Array.isArray(words) || !words.length) return false;
  return norm(words.map((w) => w.text).join('')) === norm(text);
}

/** Distributes tokens across [start,end] proportionally to their length. */
export function distributeWords(text, start, end) {
  const tokens = tokenizeWords(text);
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

/** Returns words with timings clamped to the caption window and never overlapping. */
export function ensureWords(caption) {
  const { start, end, text } = caption;
  let words = wordsMatchText(caption.words, text)
    ? caption.words.map((w) => ({ start: Number(w.start), end: Number(w.end), text: String(w.text).trim() }))
    : distributeWords(text, start, end);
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

/** Shifts words to a clip-relative timeline and clamps to [0, duration]. */
export function wordsRelativeTo(words, clipStart, clipEnd) {
  const out = [];
  for (const w of words) {
    const s = Math.max(clipStart, w.start), e = Math.min(clipEnd, w.end);
    if (e - s < 0.03) continue;
    out.push({ start: round3(s - clipStart), end: round3(e - clipStart), text: w.text });
  }
  return out;
}

/** Groups words into display lines of at most `maxChars` characters / `maxWords` words. */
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
