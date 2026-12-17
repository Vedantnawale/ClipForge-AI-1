import fs from 'node:fs';
import { HINGLISH_WORDS } from './romanize.js';

/**
 * Spelling suggestions for romanized (Hinglish) captions.
 *
 * English words spoken in a Hindi sentence are written in Devanagari by the
 * transcriber and come back spelt by sound ("distraikted", "adikted",
 * "streit"). This finds English words that *sound* like such a token, by
 * comparing phonetic keys with a small edit distance. They are suggestions for
 * the editor to offer, never applied on their own: a Hindi word can sound like
 * an English one too.
 *
 * The word list (src/data/english-words.txt, one lower-case word per line) is
 * the plain American English list shipped with most Linux systems (SCOWL).
 */
const WORDS_FILE = new URL('../data/english-words.txt', import.meta.url);
const MIN_LENGTH = 6; // shorter tokens are nearly always Hindi (sab, aapke, karne) and sound like some English word
const MAX_SUGGESTIONS = 5;

/** A loose phonetic key: spelling variants of the same sounds collapse, vowels are folded. */
export function soundKey(word) {
  let s = String(word || '').toLowerCase();
  // English endings, as they sound in Hinglish spelling
  s = s.replace(/(tion|sion|cian|tien|cien|shan|shun|shen|shin)(s?)$/, 'shn$2').replace(/(tien|cien)/g, 'shn');
  s = s.replace(/(ance|ence|ens|ans)$/, 'ns').replace(/(ture|cher|char)$/, 'chr').replace(/(ment|mant|mint)$/, 'mnt');
  s = s.replace(/ph/g, 'f').replace(/w/g, 'v').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/ck/g, 'k').replace(/z/g, 'j');
  s = s.replace(/ch/g, 'C').replace(/sh/g, 'S').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/C/g, 'ch').replace(/S/g, 'sh');
  s = s.replace(/y/g, 'i').replace(/ai|ei|ea|ie|ee|ay|ey/g, 'e').replace(/ou|au|oa|ow|oo/g, 'o').replace(/[aeiou]+/g, (v) => v[0]);
  s = s.replace(/(.)\1+/g, '$1');
  return s.length > 3 ? s.replace(/e$/, '') : s;
}

function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (row[j] < best) best = row[j];
    }
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

let dictionary;
/** `{ words: Set, keys: [[word, key]] }`, loaded once; empty when the word list is missing. */
export function loadDictionary(list) {
  if (list) { dictionary = { words: new Set(list), keys: list.map((w) => [w, soundKey(w)]) }; return dictionary; }
  if (dictionary) return dictionary;
  let words = [];
  try { words = fs.readFileSync(WORDS_FILE, 'utf8').split('\n').map((w) => w.trim()).filter(Boolean); } catch { /* no list: no suggestions */ }
  dictionary = { words: new Set(words), keys: words.filter((w) => w.length >= 4).map((w) => [w, soundKey(w)]) };
  return dictionary;
}

/** True for a token worth checking: Latin letters only, long enough, not English and not a common Hindi word. */
export function isSuspect(token) {
  const t = String(token || '').toLowerCase();
  if (!/^[a-z]+$/.test(t) || t.length < MIN_LENGTH) return false;
  if (HINGLISH_WORDS.has(t)) return false;
  const { words } = loadDictionary();
  return !words.has(t) && !(t.endsWith('s') && words.has(t.slice(0, -1)));
}

/** English words that sound like `token`, closest first (at most MAX_SUGGESTIONS). */
export function suggest(token) {
  const t = String(token || '').toLowerCase();
  const key = soundKey(t);
  if (key.length < 3) return [];
  const max = key.length >= 7 ? 2 : 1;
  const hits = [];
  for (const [w, k] of loadDictionary().keys) {
    if (k[0] !== key[0] && k[1] !== key[1]) continue; // the start of a word is rarely misheard
    const d = distance(key, k, max);
    if (d <= max) hits.push({ w, d, first: k[0] === key[0] ? 0 : 1, len: Math.abs(w.length - t.length) });
  }
  hits.sort((a, b) => a.d - b.d || a.first - b.first || a.len - b.len || a.w.localeCompare(b.w));
  return hits.slice(0, MAX_SUGGESTIONS).map((h) => h.w);
}

/** `{ word: [suggestions] }` for the tokens that look misspelt and have a suggestion. */
export function checkWords(tokens) {
  const out = {};
  for (const raw of new Set((tokens || []).map((t) => String(t || '').toLowerCase()))) {
    if (!isSuspect(raw)) continue;
    const s = suggest(raw);
    if (s.length) out[raw] = s;
  }
  return out;
}
