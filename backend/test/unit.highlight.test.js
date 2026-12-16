import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { selectHighlights, normalizeSegments, tokenize, makeTitle } from '../src/ai/highlight/heuristic.js';

const sentence = (i, text) => ({ start: i * 4, end: i * 4 + 3.6, text });

function talk(n, lang = 'en') {
  const en = ['So today I want to talk about something important.', 'Most people make this mistake when they start.', 'Why does it happen? Because nobody explains the basics.', 'Here is the trick that changed everything for me.', 'First, you write down the goal.', 'Second, you measure it every single day.', 'That is honestly the biggest lesson I learned.', 'Let me show you an example.', 'Imagine you have 100 dollars.', 'You spend 90 and save 10.', 'After one year you have 120.', 'And that is how compounding works.'];
  const hi = ['आज मैं आपको एक जरूरी बात बताना चाहता हूँ।', 'ज्यादातर लोग शुरुआत में यह गलती करते हैं।', 'ऐसा क्यों होता है? क्योंकि कोई basics नहीं समझाता।', 'यह trick मेरी जिंदगी बदल गई।', 'पहले आप अपना goal लिखिए।', 'दूसरा, रोज़ उसे measure कीजिए।', 'सच में यही सबसे बड़ी सीख है।', 'चलिए एक example देखते हैं।', 'मान लीजिए आपके पास 100 रुपये हैं।', 'आप 90 खर्च करते हैं और 10 बचाते हैं।', 'एक साल बाद आपके पास 120 होंगे।', 'और इसी तरह compounding काम करती है।'];
  const src = lang === 'hi' ? hi : en;
  return Array.from({ length: n }, (_, i) => sentence(i, src[i % src.length]));
}

describe('normalizeSegments', () => {
  test('drops invalid segments, sorts and fixes overlaps', () => {
    const out = normalizeSegments([{ start: 5, end: 7, text: 'b' }, { start: 0, end: 6, text: 'a' }, { start: 1, end: 0.5, text: 'bad' }, { start: 8, end: 9, text: '   ' }, null]);
    assert.equal(out.length, 2);
    assert.equal(out[0].text, 'a');
    assert.equal(out[1].start, 6);
  });
});

describe('tokenize', () => {
  test('handles Latin and Devanagari text', () => {
    assert.deepEqual(tokenize('Maine aapko bataya tha ki this feature kaise kaam karta hai.'), ['maine', 'aapko', 'bataya', 'tha', 'ki', 'this', 'feature', 'kaise', 'kaam', 'karta', 'hai']);
    assert.ok(tokenize('सबसे जरूरी बात!').includes('सबसे'));
  });
});

describe('selectHighlights', () => {
  test('returns nothing for an empty transcript', () => {
    const r = selectHighlights([], { count: 3 });
    assert.equal(r.selected.length, 0);
    assert.equal(r.candidates.length, 0);
  });

  test('returns a single clip covering a very short source', () => {
    const r = selectHighlights([{ start: 0, end: 4, text: 'Hello there everyone' }, { start: 4, end: 8, text: 'this is short' }], { minDuration: 20, targetDuration: 45, maxDuration: 75, count: 3 });
    assert.equal(r.selected.length, 1);
    assert.equal(r.reason, 'short-source');
    assert.equal(r.selected[0].captions.length, 2);
  });

  test('selects ranked, non-overlapping clips within duration bounds (English)', () => {
    const r = selectHighlights(talk(60), { minDuration: 20, targetDuration: 45, maxDuration: 75, count: 4 });
    assert.equal(r.selected.length, 4);
    for (const c of r.selected) {
      const d = c.end - c.start;
      assert.ok(d >= 20 - 0.5 && d <= 75 + 0.5, `duration ${d} out of bounds`);
      assert.ok(c.title.length > 0);
      assert.ok(typeof c.score === 'number');
      assert.ok(c.captions.length > 0);
      assert.ok(c.captions.every((cap) => cap.start >= c.start - 0.2 && cap.end <= c.end + 0.3));
    }
    const sorted = [...r.selected].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i += 1) {
      const overlap = Math.max(0, Math.min(sorted[i - 1].end, sorted[i].end) - Math.max(sorted[i - 1].start, sorted[i].start));
      const shorter = Math.min(sorted[i - 1].end - sorted[i - 1].start, sorted[i].end - sorted[i].start);
      assert.ok(overlap / shorter <= 0.2, 'clips overlap too much');
    }
    assert.ok(r.candidates[0].score >= r.candidates[r.candidates.length - 1].score, 'candidates are ranked');
  });

  test('works on Hindi (Devanagari) transcripts without translating text', () => {
    const r = selectHighlights(talk(40, 'hi'), { minDuration: 20, targetDuration: 40, maxDuration: 60, count: 3 });
    assert.ok(r.selected.length >= 1);
    assert.ok(/[ऀ-ॿ]/.test(r.selected[0].excerpt), 'excerpt keeps Devanagari');
    assert.ok(/[ऀ-ॿ]/.test(r.selected[0].captions[0].text));
  });

  test('avoids windows that are mostly dead air', () => {
    const sparse = [
      { start: 0, end: 3, text: 'Welcome to the show everyone, this is important.' },
      { start: 30, end: 33, text: 'Now we continue after a very long pause.' },
      { start: 60, end: 63, text: 'And another one.' },
    ];
    const r = selectHighlights(sparse, { minDuration: 20, targetDuration: 30, maxDuration: 40, count: 3 });
    assert.equal(r.selected.length, 0);
  });

  test('uses silence intervals to penalize windows', () => {
    const segs = talk(30);
    const silences = [{ start: 0, end: 60 }]; // first minute is "silent" by the audio analysis
    const r = selectHighlights(segs, { minDuration: 20, targetDuration: 40, maxDuration: 60, count: 2 }, silences);
    assert.ok(r.selected.every((c) => c.start >= 55), 'should avoid the silent region');
  });

  test('respects the requested count', () => {
    const r = selectHighlights(talk(120), { minDuration: 20, targetDuration: 30, maxDuration: 45, count: 2 });
    assert.equal(r.selected.length, 2);
  });
});

describe('makeTitle', () => {
  test('truncates and capitalises', () => {
    assert.equal(makeTitle('so today i want to talk about something important'), 'So today i want to talk about…');
    assert.equal(makeTitle('short'), 'Short');
  });
});

describe('word timings survive selection', () => {
  test('captions of selected clips keep the words array (not a count)', () => {
    const segments = [];
    for (let i = 0; i < 12; i += 1) {
      const start = i * 5, end = start + 4.5;
      const text = `Yeh sabse important baat hai number ${i} kyunki yeh kaam karta hai.`;
      const words = text.split(' ').map((t, k, arr) => ({ start: start + (k * 4.5) / arr.length, end: start + ((k + 1) * 4.5) / arr.length, text: t }));
      segments.push({ start, end, text, words });
    }
    const r = selectHighlights(segments, { targetDuration: 20, minDuration: 10, maxDuration: 30, count: 2 });
    assert.ok(r.selected.length >= 1);
    for (const c of r.selected) for (const cap of c.captions) { assert.ok(Array.isArray(cap.words)); assert.ok(cap.words.length > 3); assert.equal(typeof cap.words[0].text, 'string'); }
  });
});
