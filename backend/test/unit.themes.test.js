import './helpers.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildAss, buildAssLayers } from '../src/lib/captions.js';
import { captionStyleSchema, themeSchema, editorSettingsSchema } from '../src/lib/validate.js';
import { themePicture, themeFinish, gradeFilters } from '../src/lib/themeFilters.js';
import { buildCaptionPlan, planToAss, blockStateAt, wordStateAt, usesDesignEngine, DESIGN_KEYS, CAPTION_PRESETS, replaceStyle, pickStyle, sameStyle, balanceLines, pickKeyword, faceZonesFor, safeArea, resolveStyle, CAPTION_ANIMATIONS } from '../../shared/captions/index.js';
import { THEMES, THEME_CATEGORIES, applyTheme, themeSettings, themeFonts, themeTitles, customTheme, getTheme } from '../../shared/themes/index.js';
import { hasEffects, resolveEffects, cardRect, resolveScene, cssLook, gradeModel, GRADE_IDS } from '../../shared/themes/effects.js';
import { isBundled, fontFiles, hasBold, hasItalic, textWidth, BUNDLED_FONTS } from '../../shared/fonts.js';

const frame = { width: 1080, height: 1920 };
const words = 'Nobody is coming to rescue you so go save whoever you can today'.split(' ').map((text, i) => ({ text, start: 0.1 + i * 0.3, end: 0.36 + i * 0.3 }));
const captions = [
  { start: 0.1, end: 1.9, text: words.slice(0, 6).map((w) => w.text).join(' '), words: words.slice(0, 6) },
  { start: 1.9, end: 4, text: words.slice(6).map((w) => w.text).join(' '), words: words.slice(6) },
];
const legacy = { animation: 'karaoke', fontSize: 56, position: 'bottom', background: false, outline: true, bold: true, fontColor: '#FFFFFF', highlightColor: '#FFD400', maxWordsPerLine: 4 };

describe('caption design engine: when it is used', () => {
  test('the six original looks keep the old renderer, with or without empty design fields', () => {
    assert.equal(usesDesignEngine(legacy), false);
    assert.equal(usesDesignEngine({ ...legacy, ...Object.fromEntries(DESIGN_KEYS.map((k) => [k, null])) }), false);
    assert.equal(buildAss(captions, frame, legacy), buildAss(captions, frame, { ...legacy, letterSpacing: null, enter: null }));
  });
  test('a new look or any design field switches to the design engine', () => {
    assert.equal(usesDesignEngine({ ...legacy, animation: 'kinetic' }), true);
    assert.equal(usesDesignEngine({ ...legacy, letterSpacing: 0.1 }), true);
    assert.notEqual(buildAss(captions, frame, legacy), buildAss(captions, frame, { ...legacy, letterSpacing: 0.1 }));
  });
  test('every animation the API offers lays out without error', () => {
    for (const animation of CAPTION_ANIMATIONS) {
      const plan = buildCaptionPlan(captions, frame, { ...legacy, animation, safeZones: true });
      assert.ok(plan.blocks.length > 0, animation);
    }
  });
});

describe('caption presets', () => {
  test('there are twelve, each valid for the API and using bundled fonts with real cuts', () => {
    assert.equal(CAPTION_PRESETS.length, 12);
    assert.equal(new Set(CAPTION_PRESETS.map((p) => p.id)).size, 12);
    for (const p of CAPTION_PRESETS) {
      assert.equal(captionStyleSchema.safeParse(replaceStyle(p.style)).success, true, p.id);
      assert.ok(isBundled(p.style.font), `${p.id}: ${p.style.font}`);
      if (p.style.accentFont) assert.ok(isBundled(p.style.accentFont), p.id);
    }
  });
  test('each preset stays inside the frame and Instagram\'s safe area on a 9:16 reel', () => {
    const safe = safeArea(frame, true);
    for (const p of CAPTION_PRESETS) {
      const plan = buildCaptionPlan(captions, frame, p.style);
      assert.ok(plan.blocks.length > 0, p.id);
      for (const b of plan.blocks) {
        assert.ok(b.top >= safe.top * frame.height - 1, `${p.id}: top ${b.top}`);
        assert.ok(b.top + b.height <= safe.bottom * frame.height + 1, `${p.id}: bottom ${b.top + b.height}`);
        for (const line of b.lines) {
          const w = line.words.reduce((sum, x, i) => sum + textWidth(x.text + (x.space && i < line.words.length - 1 ? ' ' : ''), { font: x.font, size: x.size, spacing: plan.style.spacing }), 0);
          assert.ok(w <= plan.style.maxWidth * 1.02, `${p.id}: line ${Math.round(w)} px wide`);
        }
      }
    }
  });
  test('replaceStyle clears what the new look leaves out; pickStyle drops the empty fields again', () => {
    const r = replaceStyle({ animation: 'pop', fontSize: 60 });
    assert.equal(r.letterSpacing, null);
    assert.equal(r.font, null);
    assert.equal(r.uppercase, false);
    assert.equal(r.fontColor, '#FFFFFF');
    assert.equal(pickStyle(r).letterSpacing, undefined);
    assert.equal(sameStyle(r, replaceStyle({ animation: 'pop', fontSize: 60 })), true);
    assert.equal(sameStyle(r, replaceStyle({ animation: 'pop', fontSize: 61 })), false);
  });
});

describe('caption plan -> libass', () => {
  const ass = (style, opts) => planToAss(buildCaptionPlan(captions, frame, style, opts));
  test('speech sync: a word appears at its own time', () => {
    const plan = buildCaptionPlan(captions, frame, { ...legacy, animation: 'reveal', safeZones: true });
    const b = plan.blocks[0];
    const second = b.lines[0].words[1];
    assert.equal(second.t0, Math.round((words[1].start - b.start) * 1000));
    assert.equal(wordStateAt(second, second.t0 - 5).alpha, 0);
    assert.equal(wordStateAt(second, second.t0 + second.appear.ms + 1).alpha, 1);
  });
  test('karaoke sweeps with \\kf on the karaoke style', () => {
    const out = ass({ ...legacy, safeZones: true });
    assert.ok(out.front.every((l) => !l.includes(',Cap,') || !l.includes('\\kf')));
    assert.ok(out.front.some((l) => l.includes(',CapK,') && l.includes('\\kf')));
  });
  test('gradient text is cut into colour bands', () => {
    const out = ass({ ...legacy, animation: 'pop', gradient: true, gradientColor: '#FF4D9D' });
    assert.ok(out.front.filter((l) => l.includes('\\clip(')).length >= 6);
  });
  test('a background box is a rounded drawing with the chosen colour and opacity', () => {
    const out = ass({ ...legacy, animation: 'highlight', background: true, backgroundColor: '#FFFFFF', backgroundOpacity: 0.5, borderRadius: 1 });
    const box = out.front.find((l) => l.includes(',CapShape,'));
    assert.ok(box && box.includes('\\1c&HFFFFFF&') && box.includes('\\1a&H80&') && box.includes(' b '), box);
  });
  test('entrance and exit: rise moves the line, fade fades it', () => {
    const out = ass({ ...legacy, animation: 'highlight', enter: 'rise', exit: 'fade' });
    assert.ok(out.front.some((l) => l.includes('\\move(') && l.includes('\\fad(')));
  });
  test('the big kinetic word goes behind the picture only in a card scene', () => {
    const style = CAPTION_PRESETS.find((p) => p.id === 'kinetic').style;
    const behind = buildAssLayers(captions, frame, { ...style, depth: 'behind' }, 'DejaVu Sans', [], { card: true });
    assert.ok(behind.back && behind.back.includes('Dialogue:'));
    const flat = buildAssLayers(captions, frame, { ...style, depth: 'behind' }, 'DejaVu Sans', [], { card: false });
    assert.ok(!flat.back);
  });
  test('the preview state agrees with what the ASS tags say', () => {
    const plan = buildCaptionPlan(captions, frame, { ...legacy, animation: 'highlight', enter: 'zoom', exit: 'fade' });
    const b = plan.blocks[0];
    assert.equal(blockStateAt(b, b.start - 0.01), null);
    assert.ok(Math.abs(blockStateAt(b, b.start).scale - 0.85) < 1e-9);
    assert.equal(blockStateAt(b, b.start + b.enter.ms / 1000 + 0.01).scale, 1);
    assert.ok(blockStateAt(b, b.end - 0.001).opacity < 0.05);
    const pop = buildCaptionPlan(captions, frame, { ...legacy, animation: 'pop' }).blocks[0].lines[0].words[0];
    assert.ok(Math.abs(wordStateAt(pop, pop.t0).scale - 0.7) < 1e-9);
  });
  test('centred captions step off a face band when asked to', () => {
    const style = { ...legacy, animation: 'highlight', position: 'center', avoidFaces: true };
    const free = buildCaptionPlan(captions, frame, style).blocks[0];
    const moved = buildCaptionPlan(captions, frame, style, { faces: [{ y0: 0.4, y1: 0.6 }] }).blocks[0];
    assert.ok(free.top < 0.6 * frame.height && free.top + free.height > 0.4 * frame.height);
    assert.ok(moved.top >= 0.6 * frame.height || moved.top + moved.height <= 0.4 * frame.height);
  });
  test('faceZonesFor reads the face part of every crop band', () => {
    const zones = faceZonesFor({ height: 1000, bands: [{ mode: 'crop', out: { x: 0, y: 0, w: 500, h: 500 } }, { mode: 'fit', out: { x: 0, y: 500, w: 500, h: 500 } }] });
    assert.deepEqual(zones, [{ y0: 0.1, y1: 0.3 }]);
  });
});

describe('smart caption helpers', () => {
  test('balanceLines makes lines of similar width instead of a long one and an orphan', () => {
    const ws = 'the quick brown fox jumps over the lazy dog today'.split(' ').map((text) => ({ text }));
    const lines = balanceLines(ws, { maxWidth: 30, maxLines: 2 });
    assert.equal(lines.length, 2);
    const len = lines.map((l) => l.map((w) => w.text).join(' ').length);
    assert.ok(Math.abs(len[0] - len[1]) <= 8, String(len));
  });
  test('pickKeyword prefers a content word over small words', () => {
    const ws = ['you', 'are', 'the', 'greatest'].map((text) => ({ text }));
    assert.equal(pickKeyword(ws), 3);
  });
  test('fonts: only real cuts are used, never a faux bold or italic', () => {
    assert.ok(BUNDLED_FONTS.length >= 20);
    assert.equal(hasBold('Anton'), false);
    assert.equal(hasBold('Poppins'), true);
    assert.equal(hasItalic('Instrument Serif'), true);
    assert.equal(resolveStyle({ font: 'Anton', bold: true }, frame).bold, false);
    assert.ok(fontFiles('Poppins').length >= 2);
  });
});

describe('reel themes', () => {
  test('twenty themes, five in each of the four categories, with unique ids', () => {
    assert.equal(THEMES.length, 20);
    assert.equal(new Set(THEMES.map((t) => t.id)).size, 20);
    for (const c of THEME_CATEGORIES) assert.equal(THEMES.filter((t) => t.category === c.id).length, 5, c.id);
  });
  test('every theme is valid for the API, changes the picture and uses bundled fonts', () => {
    for (const t of THEMES) {
      const a = applyTheme(t);
      const parsed = editorSettingsSchema.safeParse({ captionStyle: a.captionStyle, theme: a.theme });
      assert.equal(parsed.success, true, `${t.id}: ${JSON.stringify(parsed.error?.issues?.[0])}`);
      assert.equal(hasEffects(a.theme), true, t.id);
      for (const f of themeFonts(t)) assert.ok(isBundled(f), `${t.id}: ${f}`);
      assert.ok(GRADE_IDS.includes(t.effects.grade));
    }
  });
  test('no two themes share a look: grade, effects, scene and caption design differ', () => {
    const sig = (t) => JSON.stringify([t.effects, t.scene, t.caption.animation, t.caption.font, t.caption.fontColor, t.caption.highlightColor, t.caption.fontSize]);
    assert.equal(new Set(THEMES.map(sig)).size, 20);
    const pairs = new Set(THEMES.map((t) => `${t.effects.grade}|${t.caption.font}|${t.caption.animation}`));
    assert.equal(pairs.size, 20);
  });
  test('applying a theme replaces the caption design and never carries caption text', () => {
    const a = applyTheme(getTheme('magazine-editorial'));
    assert.deepEqual(Object.keys(a).sort(), ['captionStyle', 'theme']);
    assert.equal(a.theme.scene.type, 'card');
    assert.equal(a.captionStyle.gradient, null);
  });
  test('a saved custom theme has the shape of a built-in one', () => {
    const t = getTheme('neon-cyberpunk');
    const mine = customTheme({ id: 'custom:1', name: 'Mine', caption: pickStyle(t.caption), theme: themeSettings(t) });
    assert.equal(themeSchema.safeParse(themeSettings(mine)).success, true);
    assert.deepEqual(applyTheme(mine).captionStyle, applyTheme(t).captionStyle);
  });
  test('themed titles: an opening from the clip title and a closing line on a long enough clip', () => {
    let n = 0;
    const titles = themeTitles(themeSettings(getTheme('cinematic-travel')), { clipTitle: 'Goa in two days', duration: 30, newId: () => `t${n += 1}` });
    assert.equal(titles.length, 2);
    assert.equal(titles[0].text, 'GOA IN TWO DAYS');
    assert.ok(titles[1].at + titles[1].out <= 30);
    assert.equal(themeTitles(themeSettings(getTheme('cinematic-travel')), { clipTitle: '', duration: 2, newId: () => 'x' }).length, 0);
  });
});

describe('theme effects: FFmpeg filters and the CSS preview start from the same numbers', () => {
  test('no theme and an empty theme add no filters', () => {
    assert.deepEqual(themePicture({ theme: null, W: 1080, H: 1920, duration: 5, inLabel: '[v]' }), { parts: [], out: '[v]' });
    assert.deepEqual(themeFinish({ theme: { id: 'x', effects: {}, scene: {} }, W: 1080, H: 1920, duration: 5, inLabel: '[v]' }), { parts: [], out: '[v]' });
    assert.equal(hasEffects({ id: 'x', effects: { grade: 'none', grain: 0 }, scene: { type: 'full' } }), false);
  });
  test('each effect shows up as its filter', () => {
    const theme = { id: 'x', effects: { grade: 'teal-orange', grain: 0.4, vignette: 0.5, glow: 0.4, leak: 0.3, letterbox: 0.5, chroma: 0.5, shake: 0.4, push: 0.5, motionBlur: 0.5, opening: 'fade', ending: 'flash' }, scene: {} };
    const pic = themePicture({ theme, W: 1080, H: 1920, duration: 6, inLabel: '[v]' }).parts.join(';');
    for (const f of ['scale=', 'crop=1080:1920', 'tmix=', 'rgbashift', 'gblur', 'vignette']) assert.ok(pic.includes(f), f);
    assert.match(pic, /format=yuv420p,split=2/, 'the glow is screened onto the brightness, not onto the green plane the RGB curves leave first');
    assert.match(pic, /crop=1080:1920:x='1080\*\(/, 'the zoom is centred from the zoom factor itself');
    const fin = themeFinish({ theme, W: 1080, H: 1920, duration: 6, inLabel: '[v]' }).parts.join(';');
    assert.match(fin, /noise=c0s=\d+:c0f=t\+u/, 'grain on the brightness only');
    for (const f of ['noise', 'drawbox', 'fade=']) assert.ok(fin.includes(f), f);
  });
  test('grade strength 0 is no grade at all', () => {
    assert.deepEqual(gradeFilters(resolveEffects({ grade: 'moody', gradeAmount: 0 })), []);
    assert.ok(gradeFilters(resolveEffects({ grade: 'moody' })).length > 0);
  });
  test('the export writes the very curves and eq values the preview draws', () => {
    for (const id of GRADE_IDS.filter((g) => g !== 'none')) {
      const e = resolveEffects({ grade: id });
      const m = gradeModel(e);
      const filters = gradeFilters(e).join(',');
      if (m.eq.on) assert.ok(filters.includes(`eq=contrast=${m.eq.contrast}:saturation=${m.eq.saturation}:brightness='${m.eq.brightness}'`), id);
      if (m.curved) for (const ch of ['r', 'g', 'b']) assert.ok(filters.includes(`${ch}='0/${m.tables[ch][0]} `) && filters.includes(`1/${m.tables[ch][16]}'`), `${id} ${ch}`);
      assert.equal(filters.includes('colorbalance'), false, 'per-pixel filters cannot be previewed exactly');
    }
    // a neutral grey stays grey under a grade without colour toning
    const mono = gradeModel(resolveEffects({ grade: 'mono' }));
    assert.deepEqual(mono.matrix.slice(0, 3), mono.matrix.slice(4, 7));
  });
  test('card scene: the picture is masked onto the page and the back captions go under it', () => {
    const theme = themeSettings(getTheme('kinetic-typography'));
    const pic = themePicture({ theme, W: 1080, H: 1920, duration: 6, inLabel: '[v]', assBackPath: '/tmp/back.ass', fontsDir: '/fonts' });
    const text = pic.parts.join(';');
    assert.ok(text.includes('alphamerge') && text.includes("subtitles=") && text.includes('050505'));
    assert.ok(text.indexOf('subtitles=') < text.lastIndexOf('overlay='), 'back captions are drawn before the card goes on');
    const r = cardRect(resolveScene(theme.scene), 1080, 1920);
    assert.ok(r.w % 2 === 0 && r.h % 2 === 0 && r.x >= 0 && r.y >= 0 && r.y + r.h <= 1920);
  });
  test('the CSS preview has a layer for what the export filters draw', () => {
    const look = cssLook({ grade: 'film', grain: 0.4, vignette: 0.5, leak: 0.3, letterbox: 0.5, opening: 'fade' }, 0.1, 5);
    assert.ok(look.filter.includes('#cf-grade') && look.grade.matrix.length === 12 && look.grade.tables.r.length === 17);
    for (const k of ['vignette', 'leak', 'grain']) assert.ok(look.layers.some((l) => l.key === k), k);
    assert.ok(look.bars > 0 && look.cover.opacity > 0.5);
    assert.equal(cssLook({ opening: 'fade' }, 2, 5).cover, null);
  });
});
