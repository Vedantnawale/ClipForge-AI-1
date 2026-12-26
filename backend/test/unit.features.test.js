import './helpers.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildAss, buildWordChunks, CAPTION_ANIMATIONS } from '../src/lib/captions.js';
import { ensureWords, distributeWords, wordsMatchText, groupLines } from '../src/lib/words.js';
import { computeLayout, completeRegions, regionsNeeded, isSimpleLayout } from '../src/lib/layout.js';
import { buildRenderArgs, computeFrame } from '../src/lib/ffmpeg.js';
import { captionsRelativeTo } from '../src/lib/time.js';
import { romanizeDevanagari, romanizeCaption, loanword } from '../src/lib/romanize.js';
import { resolveDisplay, applyDisplay } from '../src/lib/display.js';

const source = { width: 1920, height: 1080 };

describe('word timing helpers', () => {
  test('distributeWords spreads tokens across the window in order', () => {
    const w = distributeWords('one two three', 10, 13);
    assert.equal(w.length, 3);
    assert.equal(w[0].start, 10);
    assert.ok(w[2].end <= 13 && w[2].end > w[2].start);
    assert.ok(w[1].start >= w[0].end);
  });
  test('ensureWords keeps real timings when text matches and re-distributes when edited', () => {
    const words = [{ start: 1, end: 1.4, text: 'Hello' }, { start: 1.5, end: 2, text: 'world' }];
    assert.ok(wordsMatchText(words, 'Hello world'));
    assert.ok(!wordsMatchText(words, 'Hello there world'));
    const kept = ensureWords({ start: 1, end: 2, text: 'Hello world', words });
    assert.deepEqual(kept.map((w) => w.text), ['Hello', 'world']);
    assert.equal(kept[0].start, 1);
    const redone = ensureWords({ start: 1, end: 2, text: 'Hello there world', words });
    assert.deepEqual(redone.map((w) => w.text), ['Hello', 'there', 'world']);
  });
  test('groupLines respects word and character limits', () => {
    const words = 'a bb ccc dddd eeeee ffffff'.split(' ').map((t, i) => ({ start: i, end: i + 1, text: t }));
    const lines = groupLines(words, { maxChars: 10, maxWords: 3 });
    assert.ok(lines.every((l) => l.length <= 3));
    assert.ok(lines.every((l) => l.map((w) => w.text).join(' ').length <= 10 || l.length === 1));
  });
  test('captionsRelativeTo carries and clamps word timings', () => {
    const out = captionsRelativeTo([{ start: 8, end: 12, text: 'a b', words: [{ start: 8, end: 9, text: 'a' }, { start: 11, end: 12, text: 'b' }] }], 10, 20);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].words, [{ start: 1, end: 2, text: 'b' }]);
  });
});

describe('animated captions (ASS)', () => {
  const captions = [{ start: 0, end: 3, text: 'Yeh video dekho aur subscribe karo', words: [
    { start: 0, end: 0.4, text: 'Yeh' }, { start: 0.4, end: 0.9, text: 'video' }, { start: 0.9, end: 1.4, text: 'dekho' }, { start: 1.5, end: 1.8, text: 'aur' }, { start: 1.8, end: 2.5, text: 'subscribe' }, { start: 2.5, end: 3, text: 'karo' },
  ] }];
  const video = { width: 720, height: 1280 };

  test('buildWordChunks splits into lines and never overlaps', () => {
    const chunks = buildWordChunks(captions, { maxChars: 20, maxWords: 4 });
    assert.ok(chunks.length >= 2);
    for (let i = 1; i < chunks.length; i += 1) assert.ok(chunks[i].start >= chunks[i - 1].end);
    assert.equal(chunks[0].words[0].text, 'Yeh');
  });

  test('karaoke uses \\kf timing per word in one event per line', () => {
    const ass = buildAss(captions, video, { animation: 'karaoke', highlightColor: '#FFD400', fontColor: '#FFFFFF', maxWordsPerLine: 3 });
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    assert.equal(events.length, 2);
    assert.match(events[0], /\{\\kf40\}Yeh \{\\kf50\}video \{\\kf50\}dekho/);
    assert.match(ass, /Style: Default,DejaVu Sans,\d+,&H0000D4FF,&H00FFFFFF/); // primary = highlight (BGR), secondary = font colour
  });

  for (const animation of ['pop', 'reveal', 'comic', 'pill']) {
    test(`${animation} emits one event per spoken word with per-word tags`, () => {
      const ass = buildAss(captions, video, { animation, maxWordsPerLine: 3 });
      const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
      assert.equal(events.length, 6);
      assert.match(events[0], /0:00:00\.00,0:00:00\.40/);
      if (animation === 'pop') { assert.match(events[0], /\\fscx70\\fscy70\\t\(0,110/); assert.match(events[0], /\\alpha&HFF&/); }
      if (animation === 'reveal') assert.match(events[1], /\\alpha&H00&\\1c.*\\alpha&HFF&\\t\(0,140/);
      if (animation === 'comic') { assert.match(events[0], /YEH/); assert.match(events[0], /\\1c&H00D4FF&\\bord/); }
      if (animation === 'pill') { assert.match(events[0], /\\1c&H101010&\\3c&H00D4FF&\\xbord\d+\\ybord\d+/); assert.match(events[0], /\\3c&H000000&\\bord/); }
    });
  }

  test('animation none keeps classic one-line-per-caption output; unknown style falls back', () => {
    const ass = buildAss(captions, video, { animation: 'none' });
    assert.equal(ass.split('\n').filter((l) => l.startsWith('Dialogue:')).length, 1);
    assert.ok(!/\\kf/.test(ass));
    assert.deepEqual(CAPTION_ANIMATIONS.slice(0, 6), ['none', 'karaoke', 'comic', 'pill', 'pop', 'reveal']); // the original looks keep their place; the design system adds more after them
  });

  test('captions without word timings still animate (proportional estimate)', () => {
    const ass = buildAss([{ start: 0, end: 2, text: 'no timings here' }], video, { animation: 'pop', maxWordsPerLine: 4 });
    assert.equal(ass.split('\n').filter((l) => l.startsWith('Dialogue:')).length, 3);
  });
});

describe('layouts', () => {
  test('fill follows the detected speaker', () => {
    const lay = computeLayout(source, { layout: 'fill', regions: [{ cx: 0.2, cy: 0.5, w: 0.15, h: 0.3 }], aspectRatio: '9:16', resolution: '720p' });
    assert.equal(lay.bands.length, 1);
    assert.ok(lay.focusX < 0.2);
    assert.ok(lay.bands[0].crop.x < 200);
    assert.ok(isSimpleLayout(lay));
  });
  test('split stacks two bands vertically for portrait output and fills exactly', () => {
    const lay = computeLayout(source, { layout: 'split', regions: [{ cx: 0.3, cy: 0.35, w: 0.17, h: 0.3 }, { cx: 0.74, cy: 0.32, w: 0.15, h: 0.27 }], aspectRatio: '9:16', resolution: '720p' });
    assert.equal(lay.stack, 'v');
    assert.equal(lay.bands.length, 2);
    assert.equal(lay.bands[0].out.h + lay.bands[1].out.h, lay.height);
    assert.ok(lay.bands.every((b) => b.out.w === lay.width));
    assert.ok(lay.bands[0].crop.x + lay.bands[0].crop.w <= source.width);
    assert.ok(lay.bands[0].crop.x < lay.bands[1].crop.x);
    assert.ok(Math.abs(lay.bands[0].crop.w / lay.bands[0].crop.h - lay.bands[0].out.w / lay.bands[0].out.h) < 0.02);
  });
  test('three in landscape output goes side by side; missing regions use defaults', () => {
    const lay = computeLayout(source, { layout: 'three', regions: [{ cx: 0.5, cy: 0.5, w: 0.2, h: 0.3 }], aspectRatio: '16:9', resolution: '720p' });
    assert.equal(lay.stack, 'h');
    assert.equal(lay.bands.length, 3);
    assert.equal(lay.bands.reduce((a, b) => a + b.out.w, 0), lay.width);
    assert.equal(regionsNeeded('three'), 3);
    assert.equal(completeRegions('split', []).length, 2);
  });
  test('screenshare puts the webcam on top and fits the screen below with padding', () => {
    const lay = computeLayout(source, { layout: 'screenshare', regions: [{ cx: 0.9, cy: 0.85, w: 0.1, h: 0.2 }], aspectRatio: '9:16', resolution: '720p' });
    assert.equal(lay.bands.length, 2);
    assert.equal(lay.bands[0].out.y, 0);
    assert.equal(lay.bands[1].mode, 'fit');
    assert.equal(lay.bands[1].scaled.w, lay.width);
    assert.ok(lay.bands[1].scaled.h <= lay.bands[1].out.h);
    assert.ok(!isSimpleLayout(lay));
  });
  test('buildRenderArgs uses filter_complex with vstack for multi-band layouts and maps audio', () => {
    const lay = computeLayout(source, { layout: 'split', aspectRatio: '9:16', resolution: '720p' });
    const args = buildRenderArgs({ input: 'in.mp4', output: 'out.mp4', start: 1, end: 5, layout: lay, assPath: '/tmp/a.ass', audioEnabled: true, hasAudio: true });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /^\[0:v\]split=2\[s0\]\[s1\];\[s0\]crop=.*\[b0\];\[s1\]crop=.*\[b1\];\[b0\]\[b1\]vstack=inputs=2,setsar=1\[v\];\[v\]subtitles='.*',format=yuv420p\[vout\]$/);
    assert.ok(args.includes('[vout]') && args.includes('0:a:0'));
    assert.ok(!args.includes('-vf'));
    const silent = buildRenderArgs({ input: 'in.mp4', output: 'out.mp4', start: 1, end: 5, layout: lay, audioEnabled: false });
    assert.ok(silent.includes('-an') && !silent.includes('0:a:0'));
  });
  test('buildRenderArgs keeps the simple -vf path for a single crop and pads for screenshare', () => {
    const frame = computeFrame(source, { aspectRatio: '9:16', resolution: '720p' });
    const simple = buildRenderArgs({ input: 'i', output: 'o', start: 0, end: 2, frame });
    assert.ok(simple.includes('-vf') && !simple.includes('-filter_complex'));
    const lay = computeLayout(source, { layout: 'screenshare', aspectRatio: '9:16', resolution: '720p' });
    const args = buildRenderArgs({ input: 'i', output: 'o', start: 0, end: 2, layout: lay });
    assert.match(args[args.indexOf('-filter_complex') + 1], /pad=\d+:\d+:\d+:\d+:black/);
  });
});

describe('romanized Hinglish captions', () => {
  test('everyday spellings, loanwords and sentence case', () => {
    assert.equal(romanizeDevanagari('तो अगर तुम को प्रोब्लम लगरी है'), 'To agar tum ko problem lagri hai');
    assert.equal(romanizeDevanagari('यह वीडियो देखो और चैनल को सब्सक्राइब करो'), 'Yeh video dekho aur channel ko subscribe karo');
    assert.equal(romanizeDevanagari('मेरे पास बहुत सारे कमरे हैं'), 'Mere paas bahut saare kamre hain');
    assert.equal(romanizeDevanagari('ज्यादातर लोग शुरुआत में यह गलती करते हैं।'), 'Zyadatar log shuruaat mein yeh galti karte hain.');
    assert.equal(loanword('kamre'), null);
    assert.equal(loanword('batana'), null);
    assert.equal(loanword('problam'), 'problem');
    assert.equal(loanword('taim'), 'time');
    assert.equal(romanizeDevanagari('तु सब आँा आप'), 'Tu sab aana aap'); // stray matra from ASR
    assert.ok(!/[\u0900-\u097F]/.test(romanizeDevanagari('10 ु hunte')));
  });
  test('romanizeCaption maps each word timing', () => {
    const c = romanizeCaption({ start: 0, end: 1, text: 'क्या हाल है', words: [{ start: 0, end: 0.3, text: 'क्या' }, { start: 0.3, end: 0.6, text: 'हाल' }, { start: 0.6, end: 1, text: 'है' }] });
    assert.equal(c.text, 'Kya haal hai');
    assert.deepEqual(c.words.map((w) => w.text), ['Kya', 'haal', 'hai']);
  });
  test('resolveDisplay defaults to romanized for Hindi/Hinglish and original otherwise', () => {
    assert.equal(resolveDisplay({ settings: { transcriptDisplay: 'auto', languageMode: 'auto' }, transcript: { language: 'hi' } }), 'romanized');
    assert.equal(resolveDisplay({ settings: { transcriptDisplay: 'auto', languageMode: 'hinglish' }, transcript: { language: 'en' } }), 'romanized');
    assert.equal(resolveDisplay({ settings: { transcriptDisplay: 'auto', languageMode: 'auto' }, transcript: { language: 'en' } }), 'original');
    assert.equal(resolveDisplay({ settings: { transcriptDisplay: 'original', languageMode: 'hi' } }), 'original');
    assert.equal(resolveDisplay({ settings: { transcriptDisplay: 'romanized' } }, 'original'), 'original');
    const out = applyDisplay([{ start: 0, end: 1, text: 'नमस्ते' }], 'romanized');
    assert.equal(out[0].text, 'Namaste');
  });
});
