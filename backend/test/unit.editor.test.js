import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { keepRanges, keptDuration, cutTime, placeAttachments, buildCompositionArgs } from '../src/lib/timeline.js';
import { buildAss, buildTextEvents, safeFont } from '../src/lib/captions.js';
import { peaksFromPcm, buildRenderArgs, buildProxyArgs, computeFrame, lookFilters } from '../src/lib/ffmpeg.js';
import { videoItemSchema, compositionSchema, captionStyleSchema, lookSchema } from '../src/lib/validate.js';
import { assetExtension, isImageExtension } from '../src/lib/magic.js';
import { hasEmoji, titleMetrics, titleHtml } from '../src/lib/titleImage.js';
import { soundKey, suggest, checkWords, isSuspect } from '../src/lib/spelling.js';
import { visitSource, parseUserAgent, visitorPlace, cleanPath, cleanId, spread } from '../src/lib/analytics.js';

const band = { width: 720, height: 1280, stack: null, layout: 'fill', bands: [{ crop: { x: 0, y: 0, w: 720, h: 1280 }, out: { x: 0, y: 0, w: 720, h: 1280 }, mode: 'crop', needsCrop: false }] };
const item = (id, len, extra = {}) => ({ id, inputIndex: 0, in: 0, out: len, hasAudio: true, layout: band, ...extra });
const graph = (p) => { const { args } = buildCompositionArgs({ output: 'out.mp4', width: 720, height: 1280, inputs: ['a.mp4', 'm.mp3', 's.mp3'], inputRanges: [{ ss: 0, t: 10 }, { ss: 0, t: 10 }, { ss: 0, t: 1 }], ...p }); return { args, fc: args[args.indexOf('-filter_complex') + 1] }; };

describe('cut-out pauses', () => {
  const v = { in: 10, out: 30, cuts: [{ start: 12, end: 14 }, { start: 20, end: 21 }, { start: 40, end: 50 }] };
  test('keepRanges leaves the parts between the cuts, ignoring cuts outside the item', () => {
    assert.deepEqual(keepRanges(v), [{ in: 10, out: 12 }, { in: 14, out: 20 }, { in: 21, out: 30 }]);
    assert.equal(keptDuration(v), 17);
    assert.deepEqual(keepRanges({ in: 5, out: 9 }), [{ in: 5, out: 9 }]);
  });
  test('overlapping cuts merge and slivers between them are dropped', () => {
    assert.deepEqual(keepRanges({ in: 0, out: 10, cuts: [{ start: 2, end: 5 }, { start: 4, end: 6 }, { start: 6.03, end: 7 }] }), [{ in: 0, out: 2 }, { in: 7, out: 10 }]);
  });
  test('a clip that is cut away completely stays whole (never an empty render)', () => {
    assert.deepEqual(keepRanges({ in: 0, out: 3, cuts: [{ start: 0, end: 3 }] }), [{ in: 0, out: 3 }]);
  });
  test('cutTime moves an editor time to where it lands once the pauses are gone', () => {
    assert.equal(cutTime(v, 1), 1); // before the first cut
    assert.equal(cutTime(v, 3), 2); // inside the first cut: snaps to the cut
    assert.equal(cutTime(v, 5), 3); // after it: 2 s earlier
    assert.equal(cutTime(v, 20), 17); // the end
  });
});

describe('titles, zooms and the rest in the timeline render', () => {
  test('placeAttachments also places titles and zooms', () => {
    const video = [{ id: 'a', in: 0, out: 10, texts: [{ id: 't', at: 2, in: 0, out: 3, text: 'hi' }, { id: 'late', at: 11, in: 0, out: 2, text: 'x' }], zooms: [{ id: 'z', at: 8, in: 0, out: 5, amount: 0.2 }] }];
    const placed = placeAttachments(video, [{ start: 5, end: 15, duration: 10 }]);
    assert.equal(placed.texts.length, 1);
    assert.equal(placed.texts[0].start, 7);
    assert.equal(placed.zooms[0].start, 13);
    assert.equal(placed.zooms[0].out, 2); // cut at the end of its clip
  });
  test('a punch-in zoom scales the joined picture per frame and crops back to the frame', () => {
    const { fc } = graph({ items: [item('a', 10)], zooms: [{ start: 2, in: 0, out: 1.5, amount: 0.2 }] });
    assert.match(fc, /scale=w='iw\*\(1\+0\.200\*clip\(\(t-2\)\/0\.250,0,1\)\*clip\(\(3\.500-t\)\/0\.250,0,1\)\)'/);
    // the crop follows the zoom (its own `iw` would be the size before zooming, which pins the zoom to the top-left corner)
    assert.match(fc, /eval=frame,crop=720:1280:x='720\*\(\(1\+0\.200\*clip[^']+\)-1\)\*0\.5':y='1280\*\(\(1\+0\.200\*clip[^']+\)-1\)\*0\.4'\[vz\]/);
    assert.doesNotMatch(fc, /\(iw-720\)/);
  });
  test('no zoom, bar or audio clean-up leaves the graph as it was', () => {
    const { fc } = graph({ items: [item('a', 10)] });
    assert.doesNotMatch(fc, /\[vz\]|\[pb\]|loudnorm|afftdn|sidechaincompress/);
  });
  test('the progress bar is a colour strip that slides in over the whole length', () => {
    const { fc } = graph({ items: [item('a', 10)], progressBar: { enabled: true, color: '#FF0055', position: 'top', height: 0.01 } });
    assert.match(fc, /color=c=0xFF0055:s=720x12:r=30:d=10\[pb\]/);
    assert.match(fc, /\[pb\]overlay=x='-w\+w\*t\/10':y=0:eof_action=pass\[vpb\]/);
  });
  test('ducking compresses the music with the voice as the key; sound effects are not ducked', () => {
    const audio = [{ inputIndex: 1, in: 0, out: 10, start: 0, volume: 0.5, hasAudio: true, track: 'music' }, { inputIndex: 2, in: 0, out: 1, start: 3, volume: 1, hasAudio: true, track: 'sfx' }];
    const { fc } = graph({ items: [item('a', 10)], audio, audioFx: { ducking: true, duckAmount: 0.5 } });
    assert.match(fc, /\[a0\]asplit=2\[avoice\]\[akey\]/);
    assert.match(fc, /\[m0\]\[akey\]sidechaincompress=threshold=0\.03:ratio=11:attack=20:release=400\[aduck\]/);
    assert.match(fc, /\[avoice\]\[m1\]\[aduck\]amix=inputs=3/);
    const plain = graph({ items: [item('a', 10)], audio }).fc;
    assert.match(plain, /\[a0\]\[m1\]\[m0\]amix=inputs=3/);
    assert.doesNotMatch(plain, /sidechaincompress/);
  });
  test('hiss reduction runs on the voice, loudness on the final mix', () => {
    const { fc } = graph({ items: [item('a', 10)], audioFx: { denoise: true, normalize: true } });
    assert.match(fc, /\[a0\]highpass=f=80,afftdn=nf=-25\[aden\]/);
    assert.match(fc, /\[aden\]loudnorm=I=-14:TP=-1\.5:LRA=11,aresample=48000,aresample=async=1\[aout\]/);
  });
  test('an image overlay is a looped still input', () => {
    const { args } = buildCompositionArgs({ output: 'o.mp4', width: 720, height: 1280, items: [item('a', 10)], overlays: [{ inputIndex: 1, in: 0, out: 4, start: 1, box: { x: 0, y: 0, w: 0.3, h: 0.1 }, hasAudio: false, muted: true }], inputs: ['a.mp4', 'logo.png'], inputRanges: [{ ss: 0, t: 10 }, { ss: 0, t: 4, loop: true }] });
    const i = args.indexOf('logo.png');
    assert.deepEqual(args.slice(i - 7, i), ['-loop', '1', '-framerate', '30', '-t', '4.500', '-i']);
  });
  test('a title drawn as an image sits at its exact pixels and slides one whole frame', () => {
    const { args } = buildCompositionArgs({ output: 'o.mp4', width: 720, height: 1280, items: [item('a', 10)], overlays: [{ inputIndex: 1, in: 0, out: 4, start: 1, px: { x: -20, y: 300, w: 30, h: 22 }, hasAudio: false, muted: true, inEffect: 'left', inDuration: 0.5 }], inputs: ['a.mp4', 't.png'], inputRanges: [{ ss: 0, t: 10 }, { ss: 0, t: 4, loop: true }] });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /scale=30:22:flags=bicubic/);
    assert.match(fc, /overlay='-20\+\(-720\)\*\(1-min\(1,max\(0,\(t-1\)\/0\.500\)\)\)':300:/);
  });
});

describe('titles with emoji', () => {
  test('hasEmoji spots emoji and ignores plain and Hindi text', () => {
    assert.ok(hasEmoji('Wait for it 🔥'));
    assert.ok(hasEmoji('❤️'));
    assert.ok(!hasEmoji('Wait for it #1'));
    assert.ok(!hasEmoji('यह देखो'));
  });
  test('titleMetrics follows the preview: boxed titles get padding, plain ones a glow', () => {
    const boxed = titleMetrics({ text: 'a', size: 0.05 }, 1280);
    assert.equal(Math.round(boxed.px * 100) / 100, 55.04);
    assert.ok(boxed.pad > 0 && boxed.glow === 0);
    const plain = titleMetrics({ text: 'a', size: 0.05, background: false }, 1280);
    assert.ok(plain.pad === 0 && plain.glow > 0);
  });
  test('titleHtml escapes the text and keeps one row per line', () => {
    const html = titleHtml({ text: '<b>Hi</b> 🔥\nsecond', size: 0.05, font: 'Ubuntu', color: '#FFD400' }, 1280);
    assert.ok(!html.includes('<b>Hi</b>'));
    assert.match(html, /&#60;b&#62;Hi&#60;\/b&#62; <i>🔥<\/i>/); // the emoji is wrapped so it takes the colour font
    assert.equal(html.match(/<span>/g).length, 2);
    assert.match(html, /font-family:"Ubuntu"/);
    assert.match(html, /color:#FFD400/);
  });
});

describe('title text in the caption file', () => {
  const video = { width: 720, height: 1280 };
  test('one style and one event per title, placed by its centre', () => {
    const { styles, events } = buildTextEvents([{ start: 1, end: 4, text: 'Hook {line}\nsecond', x: 0.5, y: 0.25, size: 0.05, color: '#FFD400' }], video);
    assert.equal(styles.length, 1);
    assert.match(styles[0], /^Style: T0,DejaVu Sans,64,&H0000D4FF,/);
    assert.match(styles[0], /,3,14,0,5,0,0,0,1$/); // box, padding, centred
    assert.equal(events.length, 1);
    assert.match(events[0], /^Dialogue: 1,0:00:01\.00,0:00:04\.00,T0,,0,0,0,,\{\\an5\\pos\(360,320\)\}Hook \(line\)\\Nsecond$/);
  });
  test('appear and disappear effects become fade, move and scale tags; both together split the title in the middle', () => {
    const one = buildTextEvents([{ start: 0, end: 4, text: 'a', inEffect: 'fade', inDuration: 0.5 }], video).events;
    assert.match(one[0], /\\fad\(500,0\)/);
    const both = buildTextEvents([{ start: 0, end: 4, text: 'a', x: 0.5, y: 0.5, inEffect: 'left', inDuration: 0.5, outEffect: 'zoom', outDuration: 1 }], video).events;
    assert.equal(both.length, 2);
    assert.match(both[0], /0:00:00\.00,0:00:02\.00.*\\move\(-360,640,360,640,0,500\)/);
    assert.match(both[1], /0:00:02\.00,0:00:04\.00.*\\t\(1000,2000,\\fscx30\\fscy30\)/);
  });
  test('empty titles are skipped, and a title alone still makes a caption file', () => {
    assert.equal(buildTextEvents([{ start: 0, end: 2, text: '   ' }], video).events.length, 0);
    const ass = buildAss([], video, { animation: 'karaoke' }, 'DejaVu Sans', [{ start: 0, end: 2, text: 'Only a title' }]);
    assert.match(ass, /Style: T0,/);
    assert.match(ass, /Only a title/);
  });
  test('the caption font comes from the style when it is a safe name', () => {
    assert.match(buildAss([{ start: 0, end: 1, text: 'x' }], video, { animation: 'none', font: 'Ubuntu' }), /Style: Default,Ubuntu,/);
    assert.match(buildAss([{ start: 0, end: 1, text: 'x' }], video, { animation: 'none', font: 'Bad,Name' }, 'DejaVu Sans'), /Style: Default,DejaVu Sans,/);
    assert.equal(safeFont('Lohit Devanagari', 'x'), 'Lohit Devanagari');
    assert.equal(safeFont('a\nStyle: evil', 'x'), 'x');
  });
});

describe('schemas and small helpers', () => {
  test('a video item accepts titles, zooms and cuts, with defaults', () => {
    const v = videoItemSchema.parse({ id: 'a', kind: 'clip', clip: 'a'.repeat(24), in: 0, out: 10, texts: [{ id: 't', text: 'Hi', out: 3 }], zooms: [{ id: 'z', at: 1, out: 1.5 }], cuts: [{ start: 2, end: 3 }] });
    assert.equal(v.texts[0].size, 0.06);
    assert.equal(v.texts[0].background, true);
    assert.equal(v.zooms[0].amount, 0.15);
    assert.equal(videoItemSchema.safeParse({ id: 'a', kind: 'source', in: 0, out: 10, cuts: [{ start: 3, end: 3 }] }).success, false);
    assert.equal(videoItemSchema.safeParse({ id: 'a', kind: 'source', in: 0, out: 10, texts: [{ id: 't', text: '', out: 3 }] }).success, false);
  });
  test('progress bar, audio clean-up and the caption font validate', () => {
    const c = compositionSchema.partial().parse({ progressBar: { enabled: true }, audioFx: { ducking: true } });
    assert.equal(c.progressBar.color, '#FFD400');
    assert.equal(c.audioFx.duckAmount, 0.6);
    assert.equal(captionStyleSchema.safeParse({ font: 'Ubuntu Condensed' }).success, true);
    assert.equal(captionStyleSchema.safeParse({ font: 'x;drop' }).success, false);
    assert.equal(captionStyleSchema.safeParse({ font: null }).success, true);
  });
  test('peaksFromPcm takes the loudest sample per slice, scaled to the loudest slice', () => {
    const buf = Buffer.alloc(16);
    [0, 100, -200, 50, 0, 0, 400, -100].forEach((v, i) => buf.writeInt16LE(v, i * 2));
    assert.deepEqual(peaksFromPcm(buf, 4), [0.25, 0.5, 0, 1]);
    assert.deepEqual(peaksFromPcm(Buffer.alloc(0), 4), [0]);
  });
  test('a cover is one framed JPEG frame without audio', () => {
    const args = buildRenderArgs({ input: 'in.mp4', output: 'c.jpg', start: 5, end: 5.1, layout: { ...band, bands: [{ ...band.bands[0], needsCrop: true, crop: { x: 100, y: 0, w: 720, h: 1280 } }] }, audioEnabled: false, hasAudio: false, still: true });
    assert.ok(args.join(' ').includes('-frames:v 1 -q:v 2 -an'));
    assert.ok(!args.includes('libx264'));
  });
  test('the editing proxy is 720p, 30 fps with a keyframe every second and the index first', () => {
    const a = buildProxyArgs('in.mp4', 'out.mp4').join(' ');
    assert.ok(a.includes('scale=-2:720:flags=bilinear,fps=30'));
    assert.ok(a.includes('-g 30 -keyint_min 30 -sc_threshold 0'));
    assert.ok(a.includes('-movflags +faststart'));
  });
  test('images are accepted as assets', () => {
    assert.equal(assetExtension('logo.PNG'), '.png');
    assert.equal(isImageExtension('.webp'), true);
    assert.equal(isImageExtension('.mp4'), false);
  });
});

describe('spelling suggestions for romanized captions', () => {
  test('words spelt by sound get the English word they sound like', () => {
    assert.equal(suggest('distraikted')[0], 'distracted');
    assert.equal(suggest('adikted')[0], 'addicted');
    assert.ok(suggest('streit').includes('street'));
    assert.equal(suggest('motiveshan')[0], 'motivation');
    assert.ok(suggest('paishins').includes('patience'));
  });
  test('the sound key folds spelling variants of the same sounds', () => {
    assert.equal(soundKey('street'), soundKey('streat'));
    assert.equal(soundKey('addicted'), soundKey('adikted'));
    assert.notEqual(soundKey('camera'), soundKey('kamre'));
  });
  test('English words, short words and common Hindi words are left alone', () => {
    assert.ok(!isSuspect('problem'));
    assert.ok(!isSuspect('stories'));
    assert.ok(!isSuspect('aapke'));
    assert.ok(!isSuspect('nahi'));
    assert.ok(!isSuspect('देखो'));
    assert.ok(isSuspect('distraikted'));
  });
  test('checkWords returns only the suspect words that have a suggestion, once each', () => {
    const out = checkWords(['Adikted', 'adikted', 'phone', 'kahaniya', 'sab']);
    assert.deepEqual(Object.keys(out), ['adikted']);
    assert.equal(out.adikted[0], 'addicted');
  });
});

describe('analytics helpers', () => {
  test('visitSource: a tagged link wins, known sites get their name, the own site and nothing are direct', () => {
    assert.deepEqual(visitSource({ referrer: 'https://www.instagram.com/p/abc/?x=1', ownHost: 'clipforge.example' }), { source: 'Instagram', referrer: 'instagram.com/p/abc/' });
    assert.equal(visitSource({ referrer: 'https://www.google.co.in/', ownHost: 'clipforge.example' }).source, 'Google');
    assert.equal(visitSource({ referrer: 'https://blog.someone.dev/post', ownHost: 'clipforge.example' }).source, 'blog.someone.dev');
    assert.equal(visitSource({ referrer: 'https://www.youtube.com/watch?v=1', utmSource: 'Newsletter' }).source, 'newsletter');
    assert.deepEqual(visitSource({ referrer: 'https://clipforge.example/login', ownHost: 'www.clipforge.example:443' }), { source: 'direct', referrer: '' });
    assert.deepEqual(visitSource({ referrer: '', ownHost: 'clipforge.example' }), { source: 'direct', referrer: '' });
    assert.equal(visitSource({ referrer: 'not a url' }).source, 'direct');
  });
  test('parseUserAgent: device, browser and system; bots are marked', () => {
    assert.deepEqual(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), { device: 'mobile', browser: 'Safari', os: 'iOS' });
    assert.deepEqual(parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), { device: 'desktop', browser: 'Edge', os: 'Windows' });
    assert.deepEqual(parseUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), { device: 'mobile', browser: 'Chrome', os: 'Android' });
    assert.equal(parseUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Safari/604.1').device, 'tablet');
    assert.equal(parseUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').device, 'bot');
    assert.equal(parseUserAgent('').device, 'unknown');
  });
  test('visitorPlace reads the proxy headers and ignores unknown countries', async () => {
    assert.deepEqual(await visitorPlace({ headers: { 'cf-ipcountry': 'in', 'cf-ipcity': 'New%20Delhi' } }), { country: 'IN', city: 'New Delhi' });
    assert.deepEqual(await visitorPlace({ headers: { 'cf-ipcountry': 'XX', 'cf-ipcity': 'Nowhere' } }), { country: '', city: '' });
    assert.deepEqual(await visitorPlace({ headers: {} }), { country: '', city: '' });
  });
  test('cleanPath groups ids and drops the query; cleanId accepts only plain ids', () => {
    assert.equal(cleanPath('/app/clips/6b23cabb28b2ca49978b574d?tab=1#x'), '/app/clips/:id');
    assert.equal(cleanPath('app//projects/6b23c4a828b2ca49978b531b/edit'), '/app/projects/:id/edit');
    assert.equal(cleanPath(''), '/');
    assert.equal(cleanId('abcdef0123456789abcdef01'), 'abcdef0123456789abcdef01');
    assert.equal(cleanId('short'), '');
    assert.equal(cleanId('has spaces in it 123'), '');
  });
  test('spread gives the middle, the 95% mark and the largest', () => {
    assert.deepEqual(spread([5, 1, 3, 2, 4]), { count: 5, median: 3, p95: 5, max: 5 });
    assert.deepEqual(spread([]), { count: 0, median: 0, p95: 0, max: 0 });
  });
});

describe('4K and the studio look', () => {
  const src = { width: 1920, height: 1080 };
  test('4K scales a 9:16 crop up to exactly 2160x3840; other sizes never upscale', () => {
    const k = computeFrame(src, { aspectRatio: '9:16', resolution: '2160p' });
    assert.deepEqual([k.width, k.height], [2160, 3840]);
    const wide = computeFrame(src, { aspectRatio: '16:9', resolution: '2160p' });
    assert.deepEqual([wide.width, wide.height], [3840, 2160]);
    const hd = computeFrame(src, { aspectRatio: '9:16', resolution: '1080p' });
    assert.deepEqual([hd.width, hd.height], [608, 1080]);
  });
  test('the look is off by default and builds no filters', () => {
    assert.equal(lookSchema.parse({}).enabled, false);
    assert.deepEqual(lookFilters(null, 720, 1280), []);
    assert.deepEqual(lookFilters({ enabled: false, amount: 1, faceLight: 1 }, 720, 1280), []);
  });
  test('the look grades, sharpens and lights the chosen point', () => {
    const f = lookFilters({ enabled: true, amount: 0.5, faceLight: 1, lightX: 0.4, lightY: 0.3 }, 2160, 3840);
    assert.ok(f.some((x) => x.startsWith('eq=contrast=1.060:saturation=1.110')));
    assert.ok(f.some((x) => x.startsWith('unsharp=7:7:')));
    assert.ok(f.includes('vignette=angle=0.750:x0=w*0.400:y0=h*0.300:aspect=0.5625'));
    const lightOnly = lookFilters({ enabled: true, amount: 0, faceLight: 0.5 }, 720, 1280);
    assert.ok(!lightOnly.some((x) => x.startsWith('unsharp')) && lightOnly.some((x) => x.startsWith('vignette')));
  });
  test('the timeline render applies the look to the picture before overlays', () => {
    const base = { items: [item('a', 10)], overlays: [{ inputIndex: 1, in: 0, out: 4, start: 1, box: { x: 0, y: 0, w: 0.3, h: 0.1 }, hasAudio: false, muted: true }], inputs: ['a.mp4', 'logo.png'], inputRanges: [{ ss: 0, t: 10 }, { ss: 0, t: 4, loop: true }] };
    const on = graph({ ...base, look: { enabled: true, amount: 0.6, faceLight: 0.6 } }).fc;
    assert.ok(on.includes('[vlook]') && on.indexOf('vignette=') < on.indexOf('overlay='));
    assert.ok(!graph(base).fc.includes('vlook'));
  });
});
