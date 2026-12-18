/**
 * Local, heuristic highlight selection.
 *
 * Works purely from timestamped transcript segments plus optional silence
 * intervals (from ffmpeg silencedetect). It scores candidate windows using
 * cue words, questions, emphasis, numbers, sentence completeness, speech
 * density and boundary quality, then picks a ranked, non-overlapping set.
 *
 * This is explicitly a heuristic: it does not understand meaning the way a
 * human editor does. It is deterministic, fast, free and CPU-only.
 */

const CUE_WORDS = [
  // English hooks / emphasis
  'secret', 'important', 'never', 'always', 'biggest', 'best', 'worst', 'mistake', 'mistakes', 'why', 'how',
  'trick', 'tip', 'tips', 'truth', 'honestly', 'actually', 'remember', 'listen', 'imagine', 'because', 'problem',
  'solution', 'lesson', 'learned', 'key', 'first', 'finally', 'surprising', 'crazy', 'insane', 'amazing', 'love',
  'hate', 'money', 'free', 'warning', 'stop', 'nobody', 'everyone', 'should', 'must', 'need', 'reason', 'reasons',
  // Hinglish (romanized)
  'sabse', 'zaroori', 'jaruri', 'kabhi', 'hamesha', 'galti', 'galat', 'sahi', 'kyun', 'kyu', 'kaise', 'kya',
  'matlab', 'samjho', 'suno', 'dekho', 'socho', 'sach', 'asli', 'bada', 'badi', 'paisa', 'paise', 'trick', 'raaz',
  'secret', 'problem', 'solution', 'reason', 'yaad', 'dhyan', 'dhyaan', 'zaroor', 'bilkul', 'important',
  // Hindi (Devanagari)
  'सबसे', 'ज़रूरी', 'जरूरी', 'कभी', 'हमेशा', 'गलती', 'गलत', 'सही', 'क्यों', 'कैसे', 'क्या', 'मतलब', 'समझो',
  'सुनो', 'देखो', 'सोचो', 'सच', 'असली', 'बड़ा', 'बड़ी', 'पैसा', 'पैसे', 'राज़', 'याद', 'ध्यान', 'ज़रूर', 'बिल्कुल',
  'सीख', 'कारण', 'समस्या', 'समाधान', 'पहला', 'आखिरी',
];
const CUE_SET = new Set(CUE_WORDS);

const QUESTION_RE = /\?|^\s*(why|how|what|when|where|who|which|kya|kyun|kyu|kaise|kab|kahan|kaun|क्या|क्यों|कैसे|कब|कहाँ|कौन)\b/i;
const SENTENCE_END_RE = /[.!?।॥…]["')\]]?\s*$/;
const NUMBER_RE = /\b\d+(?:[.,]\d+)?%?\b|[०-९]+/;
const FILLER_ONLY_RE = /^(um+|uh+|hmm+|haan+|ha+|ok(ay)?|yeah|yes|no|nahi|acha+|theek hai|right)[.!?]?$/i;

export const DEFAULT_OPTIONS = {
  targetDuration: 45,
  minDuration: 20,
  maxDuration: 75,
  count: 5,
  /** Share of the shorter clip two picked clips may have in common. 0: no footage appears in two clips. */
  maxOverlapRatio: 0,
  minSpeechDensity: 0.55,
  maxGapSeconds: 2.5,
};

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s'%.]/gu, ' ') // \p{M} keeps Devanagari matras/virama attached
    .split(/\s+/)
    .map((w) => w.replace(/^[.']+|[.']+$/g, ''))
    .filter(Boolean);
}

export function normalizeSegments(segments) {
  const out = [];
  for (const s of segments || []) {
    if (!s) continue;
    const start = Number(s.start), end = Number(s.end);
    const text = String(s.text || '').replace(/\s+/g, ' ').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text) continue;
    const item = { start, end, text };
    if (Array.isArray(s.words) && s.words.length) item.words = s.words.map((w) => ({ start: Number(w.start), end: Number(w.end), text: String(w.text || '').trim() })).filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
    out.push(item);
  }
  out.sort((a, b) => a.start - b.start);
  // Clamp overlaps between consecutive segments.
  for (let i = 1; i < out.length; i += 1) {
    if (out[i].start < out[i - 1].end) out[i].start = out[i - 1].end;
    if (out[i].end <= out[i].start) out[i].end = out[i].start + 0.01;
  }
  return out;
}

export function featurize(segments) {
  return segments.map((s, i) => {
    const tokens = tokenize(s.text);
    const wordCount = tokens.length;
    const duration = s.end - s.start;
    const cues = tokens.filter((t) => CUE_SET.has(t));
    const prevGap = i === 0 ? 2 : s.start - segments[i - 1].end;
    const nextGap = i === segments.length - 1 ? 2 : segments[i + 1].start - s.end;
    const exclaim = (s.text.match(/!/g) || []).length;
    return {
      ...s, // keeps `words` (timings) when present
      i,
      wordCount,
      duration,
      rate: duration > 0 ? wordCount / duration : 0,
      cues,
      isQuestion: QUESTION_RE.test(s.text),
      endsSentence: SENTENCE_END_RE.test(s.text),
      hasNumber: NUMBER_RE.test(s.text),
      exclaim,
      filler: FILLER_ONLY_RE.test(s.text.trim()) || wordCount < 2,
      prevGap,
      nextGap,
    };
  });
}

export function scoreSegment(f) {
  if (f.filler) return 0;
  let score = Math.min(f.wordCount, 25) / 25; // more content = more signal
  score += Math.min(f.cues.length, 3) * 0.45;
  if (f.isQuestion) score += 0.5;
  if (f.hasNumber) score += 0.25;
  if (f.exclaim) score += 0.2;
  if (f.endsSentence) score += 0.15;
  if (f.rate > 1.6 && f.rate < 4.5) score += 0.15; // natural energetic speech
  if (f.rate > 0 && f.rate < 0.8) score -= 0.2; // very slow / sparse
  return score;
}

function overlapRatio(a, b) {
  const inter = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const shorter = Math.min(a.end - a.start, b.end - b.start);
  return shorter > 0 ? inter / shorter : 0;
}

function silenceWithin(silences, start, end) {
  let total = 0;
  for (const s of silences || []) {
    total += Math.max(0, Math.min(s.end, end) - Math.max(s.start, start));
  }
  return total;
}

function startsAfterSilence(silences, start) {
  return (silences || []).some((s) => s.end <= start + 0.05 && s.end >= start - 1.2);
}

export function makeTitle(text, maxWords = 7) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ');
  let title = words.slice(0, maxWords).join(' ');
  title = title.replace(/[,;:\-–—]+$/g, '').trim();
  if (words.length > maxWords) title += '…';
  return title.charAt(0).toUpperCase() + title.slice(1) || 'Untitled clip';
}

/**
 * Builds and scores all candidate windows.
 * Returns candidates sorted by score (desc), already de-overlapped.
 */
export function selectHighlights(rawSegments, rawOptions = {}, silences = []) {
  const opts = { ...DEFAULT_OPTIONS, ...rawOptions };
  const segments = featurize(normalizeSegments(rawSegments));
  if (segments.length === 0) return { candidates: [], selected: [], reason: 'No speech segments to analyse' };
  const segScores = segments.map(scoreSegment);
  const totalSpeech = segments.reduce((a, s) => a + s.duration, 0);

  // Whole video shorter than minimum: single clip covering all speech.
  const first = segments[0], last = segments[segments.length - 1];
  if (last.end - first.start <= opts.minDuration) {
    const captions = segments.map(({ start, end, text, words }) => ({ start, end, text, ...(words ? { words } : {}) }));
    const text = segments.map((s) => s.text).join(' ');
    const clip = { start: first.start, end: last.end, score: 1, title: makeTitle(text), reason: 'Whole video is shorter than the minimum clip length', excerpt: text.slice(0, 600), captions, features: ['short-source'] };
    return { candidates: [clip], selected: [clip], reason: 'short-source' };
  }

  const candidates = [];
  for (let i = 0; i < segments.length; i += 1) {
    const startSeg = segments[i];
    if (startSeg.filler) continue;
    const startsClean = i === 0 || segments[i - 1].endsSentence || startSeg.prevGap > 0.7 || startsAfterSilence(silences, startSeg.start);

    let j = i;
    let gapBreak = false;
    while (j < segments.length) {
      const windowStart = startSeg.start;
      const windowEnd = segments[j].end;
      const dur = windowEnd - windowStart;
      if (j > i && segments[j].start - segments[j - 1].end > opts.maxGapSeconds) { gapBreak = true; break; }
      if (dur > opts.maxDuration) break;
      if (dur >= opts.minDuration) {
        const endsClean = segments[j].endsSentence || segments[j].nextGap > 0.7 || j === segments.length - 1;
        // Only consider windows that end at a natural boundary, or hit the target precisely.
        if (endsClean || dur >= opts.targetDuration) {
          const slice = segments.slice(i, j + 1);
          const speech = slice.reduce((a, s) => a + s.duration, 0);
          const density = speech / dur;
          const silence = silenceWithin(silences, windowStart, windowEnd);
          const effectiveDensity = silences.length ? Math.min(density, 1 - silence / dur) : density;
          if (effectiveDensity >= opts.minSpeechDensity) {
            const content = slice.reduce((a, s, k) => a + segScores[i + k], 0) / Math.sqrt(slice.length);
            const durationFit = 1 - Math.min(1, Math.abs(dur - opts.targetDuration) / opts.targetDuration);
            const hookBonus = slice.slice(0, 2).some((s) => s.cues.length || s.isQuestion) ? 0.35 : 0;
            const qaBonus = slice[0].isQuestion && slice.length > 1 && !slice[1].isQuestion ? 0.3 : 0;
            const wordsTotal = slice.reduce((a, s) => a + s.wordCount, 0);
            const features = [];
            if (hookBonus) features.push('hook');
            if (qaBonus) features.push('question-answer');
            if (slice.some((s) => s.cues.length)) features.push(`cue words: ${[...new Set(slice.flatMap((s) => s.cues))].slice(0, 4).join(', ')}`);
            if (slice.some((s) => s.hasNumber)) features.push('numbers/specifics');
            if (startsClean && endsClean) features.push('clean boundaries');
            if (effectiveDensity > 0.85) features.push('dense speech');
            const score = content * 1.0 + durationFit * 0.8 + hookBonus + qaBonus + (startsClean ? 0.3 : -0.2) + (endsClean ? 0.3 : -0.3) + (effectiveDensity - 0.6) * 0.8 + Math.min(wordsTotal, 120) / 400;
            const text = slice.map((s) => s.text).join(' ');
            candidates.push({
              start: Math.max(0, windowStart - 0.15),
              end: windowEnd + 0.2,
              score: Math.round(score * 1000) / 1000,
              title: makeTitle(slice[0].text),
              reason: features.length ? features.join(' · ') : 'coherent speech block',
              excerpt: text.length > 600 ? `${text.slice(0, 597)}…` : text,
              captions: slice.map(({ start, end, text: t, words }) => ({ start, end, text: t, ...(words ? { words } : {}) })),
              features,
              density: Math.round(effectiveDensity * 100) / 100,
            });
          }
        }
      }
      j += 1;
    }
    if (gapBreak && j === i) continue;
  }

  candidates.sort((a, b) => b.score - a.score);
  const selected = [];
  for (const c of candidates) {
    if (selected.length >= opts.count) break;
    if (selected.every((s) => overlapRatio(s, c) <= opts.maxOverlapRatio)) selected.push(c);
  }
  selected.sort((a, b) => a.start - b.start);
  return { candidates, selected, reason: candidates.length ? 'ok' : 'No window satisfied the duration/density constraints', totalSpeech };
}
