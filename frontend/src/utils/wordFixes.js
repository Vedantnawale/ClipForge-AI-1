import { matcher } from './findReplace.js';

/**
 * The user's own spelling corrections for captions ("distraikted" →
 * "distracted") and the words they chose to keep as they are. Both are kept in
 * this browser's local storage, so a word fixed once is offered again on every
 * other clip; they are not sent to the server.
 */
const KEY = 'clipforge.wordFixes';
const clean = (w) => String(w || '').trim().toLowerCase();

export function loadWordFixes() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const fixes = {};
    for (const [from, to] of Object.entries(raw.fixes || {})) if (clean(from) && String(to || '').trim()) fixes[clean(from)] = String(to).trim();
    return { fixes, ignored: [...new Set((raw.ignored || []).map(clean).filter(Boolean))] };
  } catch { return { fixes: {}, ignored: [] }; }
}
export function saveWordFixes(store) {
  try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* storage full or blocked: the corrections still apply to this clip */ }
}
export const rememberFix = (store, from, to) => ({ fixes: { ...store.fixes, [clean(from)]: String(to).trim() }, ignored: store.ignored.filter((w) => w !== clean(from)) });
export const forgetFix = (store, from) => { const fixes = { ...store.fixes }; delete fixes[clean(from)]; return { ...store, fixes }; };
export const ignoreWord = (store, word) => ({ ...store, ignored: [...new Set([...store.ignored, clean(word)])] });

/** Every distinct Latin-letter word in the captions with how often it appears: `Map(word → count)`, lower case. */
export function captionWords(captions) {
  const out = new Map();
  for (const c of captions || []) for (const w of String(c.text || '').toLowerCase().match(/[a-z]+/g) || []) out.set(w, (out.get(w) || 0) + 1);
  return out;
}

/** Saved corrections that match a word of these captions: `[{ from, to, count }]`. */
export function pendingFixes(captions, store) {
  const words = captionWords(captions);
  return Object.entries(store.fixes).filter(([from, to]) => words.has(from) && from !== clean(to)).map(([from, to]) => ({ from, to, count: words.get(from) }));
}

const keepCase = (found, to) => (/^\p{Lu}/u.test(found) && !/^\p{Lu}/u.test(to) ? to.charAt(0).toUpperCase() + to.slice(1) : to);
const strip = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/**
 * Applies corrections `[{ from, to }]` to the captions (whole words, any
 * letter case; a capital first letter is kept). Returns `{ captions, count }`.
 * Word timings stay when one word becomes one word; otherwise the line drops
 * them and is re-timed evenly, as for any edited line.
 */
export function applyFixes(captions, pairs) {
  let count = 0;
  let next = captions || [];
  for (const { from, to: rawTo } of pairs || []) {
    const re = matcher(from);
    const to = String(rawTo || '').trim();
    if (!re || !to) continue;
    const single = !/\s/.test(to);
    next = next.map((c) => {
      const text = String(c.text || '');
      const hits = (text.match(re) || []).length;
      if (!hits) return c;
      count += hits;
      const out = { ...c, text: text.replace(re, (m) => keepCase(m, to)) };
      if (c.words?.length) {
        if (single) out.words = c.words.map((w) => (strip(w.text) === strip(from) ? { ...w, text: String(w.text).replace(re, (m) => keepCase(m, to)) } : w));
        else delete out.words;
      }
      return out;
    });
  }
  return { captions: next, count };
}
