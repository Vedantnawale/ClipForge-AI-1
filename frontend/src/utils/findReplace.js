/**
 * Find and replace in caption text. Matches whole words only (so fixing
 * "hai" does not touch "hain"), ignoring case, in any script.
 */
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const EDGE = '[\\p{L}\\p{M}\\p{N}]';
const strip = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

export function matcher(find) {
  const f = String(find || '').trim();
  if (!f) return null;
  return new RegExp(`(?<!${EDGE})${escape(f).replace(/\s+/g, '\\s+')}(?!${EDGE})`, 'giu');
}

export function countMatches(captions, find) {
  const re = matcher(find);
  if (!re) return 0;
  return (captions || []).reduce((n, c) => n + (String(c.text || '').match(re) || []).length, 0);
}

/**
 * Returns `{ captions, count }` with every match replaced. Word timings are
 * kept when one word is swapped for one word; otherwise the changed line drops
 * them and its words are re-timed evenly (the editor's normal behaviour for an
 * edited line).
 */
export function replaceInCaptions(captions, find, replace) {
  const re = matcher(find);
  if (!re) return { captions, count: 0 };
  const to = String(replace ?? '').trim();
  const oneForOne = !/\s/.test(String(find).trim()) && to && !/\s/.test(to);
  let count = 0;
  const next = (captions || []).map((c) => {
    const text = String(c.text || '');
    const hits = (text.match(re) || []).length;
    if (!hits) return c;
    count += hits;
    const out = { ...c, text: text.replace(re, to).replace(/\s{2,}/g, ' ').trim() };
    if (c.words?.length) {
      if (oneForOne) out.words = c.words.map((w) => (strip(w.text) === strip(find) ? { ...w, text: String(w.text).replace(re, to) } : w));
      else delete out.words;
    }
    return out;
  });
  return { captions: next, count };
}
