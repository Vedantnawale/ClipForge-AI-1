/**
 * Word-timing helpers for animated captions, used by the export (libass) and
 * by the editor's live preview, so both animate exactly the same groups.
 *
 * A caption is { start, end, text, words?: [{ start, end, text }] }. When the
 * caption has word timings that still match its text, they are used; when the
 * text was edited (or the model gave no word timings) the words are laid out
 * proportionally to their length across the caption window. The animation is
 * then still correct in order and overall timing, just not sample-accurate.
 */
export const round3 = (n) => Math.round(n * 1000) / 1000;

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

/**
 * Splits clip-relative captions into word groups ("chunks"), each one display line.
 * Returns [{ start, end, words:[{start,end,text}] }]; chunks never overlap.
 */
export function buildWordChunks(captions, { maxChars = 26, maxWords = 4 } = {}) {
  const chunks = [];
  const sorted = (captions || []).filter((c) => c && c.end > c.start && String(c.text || '').trim()).sort((a, b) => a.start - b.start);
  sorted.forEach((c, sentence) => {
    const words = ensureWords(c);
    const lines = groupLines(words, { maxChars, maxWords });
    lines.forEach((line, k) => chunks.push({ start: line[0].start, words: line, captionEnd: c.end, sentence, first: k === 0, last: k === lines.length - 1 }));
  });
  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    const last = ch.words[ch.words.length - 1];
    const next = chunks[i + 1];
    let end = next ? Math.min(next.start, last.end + 1.0) : Math.max(last.end, Math.min(ch.captionEnd, last.end + 1.0));
    if (end - ch.start < 0.3) end = ch.start + 0.3;
    if (next && end > next.start) next.start = Math.max(next.start, end); // never overlap chunks
    ch.end = end;
    delete ch.captionEnd;
  }
  return chunks;
}

/**
 * Breaks a list of words into at most `maxLines` lines of similar width (a
 * short last line under a long first one reads badly). `width(word)` gives a
 * word's width in any unit; `maxWidth` is the room on one line in that unit.
 * Returns arrays of words; a single line when everything fits.
 */
export function balanceLines(words, { maxWidth, maxLines = 2, width = (w) => w.text.length, space = 1 } = {}) {
  const n = words.length;
  if (!n) return [];
  const widths = words.map(width);
  const lineWidth = (a, b) => { let s = 0; for (let i = a; i < b; i += 1) s += widths[i] + (i > a ? space : 0); return s; };
  const total = lineWidth(0, n);
  if (total <= maxWidth || n === 1) return [words];
  const lines = Math.min(maxLines, n, Math.max(2, Math.ceil(total / maxWidth)));
  // every way to cut n words into `lines` runs is small for captions (n < 20): pick the cut with the least spread
  let best = null;
  const cuts = [];
  const walk = (from, left) => {
    if (left === 1) {
      const parts = [...cuts, n];
      let a = 0, worst = 0, least = Infinity, over = 0;
      for (const b of parts) { const lw = lineWidth(a, b); worst = Math.max(worst, lw); least = Math.min(least, lw); if (lw > maxWidth) over += lw - maxWidth; a = b; }
      const cost = over * 10 + (worst - least);
      if (!best || cost < best.cost) best = { cost, parts };
      return;
    }
    for (let i = from + 1; i <= n - (left - 1); i += 1) { cuts.push(i); walk(i, left - 1); cuts.pop(); }
  };
  walk(0, lines);
  const out = [];
  let a = 0;
  for (const b of best.parts) { out.push(words.slice(a, b)); a = b; }
  return out;
}
