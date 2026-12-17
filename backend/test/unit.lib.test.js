import './helpers.js';
import { test, describe } from 'node:test';
import os from 'node:os';
import fs from 'node:fs';
import nodePath from 'node:path';
import assert from 'node:assert/strict';
import { validateRange, captionsRelativeTo, assTime, formatTimestamp } from '../src/lib/time.js';
import { buildRenderArgs, computeFrame, buildExtractAudioArgs, parseSilences, escapeFilterPath, buildRepackArgs } from '../src/lib/ffmpeg.js';
import { buildAss, buildSrt, wrapCaption } from '../src/lib/captions.js';
import { romanizeDevanagari, hasDevanagari } from '../src/lib/romanize.js';
import { parsePublicUrl, assertPublicUrl, isPrivateAddress } from '../src/lib/ssrf.js';
import { sniffVideo, safeExtension, mp4NeedsRepack } from '../src/lib/magic.js';
import { canTransition } from '../src/models/ProcessingJob.js';
import { LocalStorage } from '../src/lib/storage/localStorage.js';

describe('time helpers', () => {
  test('validateRange enforces bounds', () => {
    assert.deepEqual(validateRange(1, 11, 100, { minDuration: 5, maxDuration: 60 }), { start: 1, end: 11 });
    assert.throws(() => validateRange(-1, 5, 100), /Start/);
    assert.throws(() => validateRange(5, 5, 100), /End must be after/);
    assert.throws(() => validateRange(0, 200, 100), /exceeds source duration/);
    assert.throws(() => validateRange(0, 2, 100, { minDuration: 5 }), /at least/);
    assert.throws(() => validateRange(0, 90, 100, { maxDuration: 60 }), /at most/);
    assert.throws(() => validateRange('a', 1, 100), /numbers/);
  });
  test('captionsRelativeTo clamps and rebases', () => {
    const out = captionsRelativeTo([{ start: 8, end: 12, text: 'a' }, { start: 12, end: 20, text: 'b' }, { start: 30, end: 31, text: 'c' }], 10, 20);
    assert.deepEqual(out, [{ start: 0, end: 2, text: 'a' }, { start: 2, end: 10, text: 'b' }]);
  });
  test('assTime + formatTimestamp', () => {
    assert.equal(assTime(3661.5), '1:01:01.50');
    assert.equal(formatTimestamp(65), '01:05');
    assert.equal(formatTimestamp(3600), '1:00:00');
  });
});

describe('ffmpeg argument construction', () => {
  const source = { width: 1920, height: 1080 };
  test('computeFrame crops to 9:16 centred and scales to 720p short side', () => {
    const f = computeFrame(source, { aspectRatio: '9:16', focusX: 0.5, resolution: '720p' });
    assert.equal(f.crop.h, 1080);
    assert.equal(f.crop.w, 608); // floor(1080*9/16)=607 -> even 608
    assert.ok(f.crop.x > 600 && f.crop.x < 700);
    assert.equal(f.width % 2, 0);
    assert.equal(f.height, 1080); // short side 608 < 720, never upscale
    assert.ok(f.needsCrop);
  });
  test('computeFrame honours focus and never upscales', () => {
    const left = computeFrame(source, { aspectRatio: '1:1', focusX: 0 });
    const right = computeFrame(source, { aspectRatio: '1:1', focusX: 1 });
    assert.equal(left.crop.x, 0);
    assert.equal(right.crop.x, 1920 - 1080);
    const small = computeFrame({ width: 640, height: 360 }, { aspectRatio: '16:9', resolution: '1080p' });
    assert.equal(small.width, 640);
    assert.ok(!small.needsCrop);
  });
  test('buildRenderArgs uses argument arrays and never adds overlays', () => {
    const frame = computeFrame(source, { aspectRatio: '9:16', resolution: '720p' });
    const args = buildRenderArgs({ input: '/in/a b.mp4', output: '/out/c.mp4', start: 10, end: 25, frame, assPath: "/tmp/x's.ass", audioEnabled: true, volume: 0.5, format: 'mp4' });
    assert.ok(Array.isArray(args));
    assert.equal(args[args.indexOf('-ss') + 1], '10.000');
    assert.equal(args[args.indexOf('-t') + 1], '15.000');
    assert.equal(args[args.indexOf('-i') + 1], '/in/a b.mp4');
    const vf = args[args.indexOf('-vf') + 1];
    assert.match(vf, /^crop=608:1080:\d+:0,subtitles='\/tmp\/x\\'s\.ass',format=yuv420p$/);
    assert.ok(!vf.includes('drawtext') && !vf.includes('overlay'), 'no watermark filters');
    assert.equal(args[args.indexOf('-af') + 1], 'volume=0.500');
    assert.ok(args.includes('libx264'));
    assert.equal(args[args.length - 1], '/out/c.mp4');
  });
  test('buildRenderArgs disables audio and supports webm', () => {
    const frame = computeFrame(source, { aspectRatio: 'source', resolution: 'source' });
    const args = buildRenderArgs({ input: 'i', output: 'o.webm', start: 0, end: 5, frame, audioEnabled: false, format: 'webm' });
    assert.ok(args.includes('-an'));
    assert.ok(args.includes('libvpx-vp9'));
    assert.ok(!args.includes('-vf') || !args[args.indexOf('-vf') + 1].includes('crop='));
  });
  test('buildRenderArgs rejects invalid ranges', () => {
    const frame = computeFrame(source, {});
    assert.throws(() => buildRenderArgs({ input: 'i', output: 'o', start: 5, end: 5, frame }), /Invalid clip range/);
  });
  test('extract audio args produce 16k mono wav', () => {
    const a = buildExtractAudioArgs('in.mp4', 'out.wav');
    assert.ok(a.includes('-ar') && a[a.indexOf('-ar') + 1] === '16000');
    assert.ok(a.includes('-ac') && a[a.indexOf('-ac') + 1] === '1');
  });
  test('parseSilences reads silencedetect output', () => {
    const out = parseSilences('[silencedetect] silence_start: 1.5\n[silencedetect] silence_end: 3.25 | silence_duration: 1.75\nsilence_start: 10\n');
    assert.deepEqual(out, [{ start: 1.5, end: 3.25 }]);
  });
  test('escapeFilterPath escapes filter metacharacters', () => {
    assert.equal(escapeFilterPath("C:\\a,b;c'[d]"), "C\\:/a\\,b\\;c\\'\\[d\\]");
  });
});

describe('captions', () => {
  test('buildAss renders style and dialogue lines without branding', () => {
    const ass = buildAss([{ start: 0, end: 2.5, text: 'Hello {world}' }, { start: 2.5, end: 5, text: 'नमस्ते दुनिया' }], { width: 720, height: 1280 }, { fontSize: 42, position: 'top', background: true, fontColor: '#FFCC00', animation: 'none' }, 'DejaVu Sans');
    assert.match(ass, /PlayResX: 720/);
    assert.match(ass, /Style: Default,DejaVu Sans,42,&H0000CCFF,/);
    assert.match(ass, /,8,40,40,/); // alignment top
    assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:02\.50,Default,,0,0,0,,Hello \(world\)/);
    assert.match(ass, /नमस्ते दुनिया/);
    assert.ok(!/clipforge/i.test(ass));
  });
  test('wrapCaption wraps long lines', () => {
    const w = wrapCaption('one two three four five six seven eight nine ten eleven twelve', 20);
    assert.ok(w.split('\n').length >= 2 && w.split('\n').length <= 3);
  });
  test('buildSrt', () => {
    assert.match(buildSrt([{ start: 0, end: 1.5, text: 'hi' }]), /1\n00:00:00,000 --> 00:00:01,500\nhi/);
  });
});

describe('romanize', () => {
  test('romanizes Devanagari and leaves Latin untouched', () => {
    const out = romanizeDevanagari('मैंने आपको बताया था कि this feature कैसे काम करता है।');
    assert.ok(!hasDevanagari(out));
    assert.ok(out.includes('this feature'));
    assert.match(out, /kaise/);
    assert.match(out, /kaam/);
    assert.equal(romanizeDevanagari('plain english'), 'plain english');
    assert.equal(romanizeDevanagari(''), '');
  });
});

describe('ssrf guard', () => {
  test('rejects non-http, credentials, local and private targets', () => {
    assert.throws(() => parsePublicUrl('ftp://example.com/a.mp4'), /http/);
    assert.throws(() => parsePublicUrl('http://user:pw@example.com/a.mp4'), /credentials/);
    assert.throws(() => parsePublicUrl('http://localhost/a.mp4'), /Local/);
    assert.throws(() => parsePublicUrl('http://127.0.0.1/a.mp4'), /Private/);
    assert.throws(() => parsePublicUrl('http://10.1.2.3/a.mp4'), /Private/);
    assert.throws(() => parsePublicUrl('http://169.254.169.254/latest/meta-data'), /Private/);
    assert.throws(() => parsePublicUrl('http://[::1]/a.mp4'), /Private/);
    assert.throws(() => parsePublicUrl('not a url'), /Invalid URL/);
    assert.equal(parsePublicUrl('https://example.com/a.mp4').hostname, 'example.com');
  });
  test('isPrivateAddress', () => {
    assert.equal(isPrivateAddress('8.8.8.8'), false);
    assert.equal(isPrivateAddress('192.168.1.1'), true);
    assert.equal(isPrivateAddress('::ffff:10.0.0.1'), true);
    assert.equal(isPrivateAddress('2606:4700::1111'), false);
  });
  test('assertPublicUrl checks resolved addresses', async () => {
    const privateLookup = async () => [{ address: '10.0.0.5', family: 4 }];
    await assert.rejects(assertPublicUrl('http://evil.example/a.mp4', privateLookup), /private/);
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const url = await assertPublicUrl('http://ok.example/a.mp4', publicLookup);
    assert.equal(url.hostname, 'ok.example');
  });
});

describe('magic bytes + extensions', () => {
  test('detects containers', () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]);
    assert.equal(sniffVideo(mp4), 'mp4');
    assert.equal(sniffVideo(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(12)])), 'matroska');
    assert.equal(sniffVideo(Buffer.from('this is not a video at all')), null);
  });
  test('safeExtension', () => {
    assert.equal(safeExtension('a.MP4'), '.mp4');
    assert.equal(safeExtension('a.exe'), null);
  });
});

describe('mp4 layout for browser playback', () => {
  const box = (type, payload = 8) => { const b = Buffer.alloc(8 + payload); b.writeUInt32BE(8 + payload, 0); b.write(type, 4, 'latin1'); return b; };
  const file = (name, ...boxes) => { const p = nodePath.join(os.tmpdir(), `clipforge-test-${process.pid}-${name}.mp4`); fs.writeFileSync(p, Buffer.concat(boxes)); return p; };
  test('mp4NeedsRepack flags fragmented files and files with the index after the media', async () => {
    const cases = [
      ['faststart', [box('ftyp'), box('moov', 64), box('mdat', 256)], false],
      ['faststart-free', [box('ftyp'), box('free'), box('moov', 64), box('mdat', 256)], false],
      ['moov-last', [box('ftyp'), box('free'), box('mdat', 256), box('moov', 64)], true],
      ['fragmented', [box('ftyp'), box('moov', 64), box('moof', 32), box('mdat', 256), box('moof', 32), box('mdat', 256)], true],
      ['not-mp4', [Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])], false],
    ];
    for (const [name, boxes, expected] of cases) {
      const p = file(name, ...boxes);
      try { assert.equal(await mp4NeedsRepack(p), expected, name); } finally { fs.unlinkSync(p); }
    }
  });
  test('buildRepackArgs copies the streams (no re-encode) and puts the index first', () => {
    const args = buildRepackArgs('/tmp/in file.mp4', '/tmp/out.mp4');
    assert.deepEqual(args.slice(args.indexOf('-c'), args.indexOf('-c') + 2), ['-c', 'copy']);
    assert.deepEqual(args.slice(args.indexOf('-movflags'), args.indexOf('-movflags') + 2), ['-movflags', '+faststart']);
    assert.ok(args.includes('/tmp/in file.mp4') && args[args.length - 1] === '/tmp/out.mp4', 'paths are passed as plain arguments');
    assert.ok(!args.some((a) => /libx264|-crf|-vf/.test(a)), 'nothing is re-encoded or filtered');
  });
});

describe('job transitions', () => {
  test('only legal transitions are allowed', () => {
    assert.ok(canTransition('queued', 'running'));
    assert.ok(canTransition('running', 'completed'));
    assert.ok(canTransition('running', 'failed'));
    assert.ok(canTransition('running', 'queued'));
    assert.ok(!canTransition('completed', 'running'));
    assert.ok(!canTransition('failed', 'completed'));
    assert.ok(!canTransition('queued', 'completed'));
  });
});

describe('storage', () => {
  test('rejects path traversal', () => {
    const s = new LocalStorage(process.env.MEDIA_DIR);
    assert.throws(() => s.resolve('../etc/passwd'));
    assert.throws(() => s.resolve('sources/../../x'));
    assert.throws(() => s.resolve('/abs/path'));
    assert.ok(s.resolve('sources/abc/source.mp4').startsWith(s.root));
  });
});
