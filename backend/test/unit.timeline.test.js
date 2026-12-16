import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TRANSITION_TYPES, TRANSITION_INFO, clampTransition, timelinePositions, timelineDuration, buildCompositionArgs, shiftCaptions, hideCaptionsDuring, placeAttachments, attachLegacyTracks } from '../src/lib/timeline.js';
import { computeLayout } from '../src/lib/layout.js';
import { compositionSchema } from '../src/lib/validate.js';

const source = { width: 1920, height: 1080 };
const lay = computeLayout(source, { layout: 'fill', aspectRatio: '9:16', resolution: '720p' });
const item = (id, dur, extra = {}) => ({ id, inputIndex: 0, in: 0, out: dur, hasAudio: true, volume: 1, muted: false, layout: lay, segments: null, ...extra });

describe('timeline maths', () => {
  test('every transition maps to an FFmpeg xfade name', () => {
    for (const t of TRANSITION_TYPES) assert.ok(TRANSITION_INFO[t].xfade, t);
  });
  test('clampTransition never exceeds half the shorter neighbour', () => {
    assert.equal(clampTransition(2, item('a', 10), item('b', 1.2)), 0.6);
    assert.equal(clampTransition(0.5, item('a', 10), item('b', 10)), 0.5);
    assert.equal(clampTransition(9, item('a', 10), item('b', 10)), 3);
  });
  test('timelinePositions overlaps items by the transition length', () => {
    const items = [item('a', 4), item('b', 6), item('c', 2)];
    const { positions, duration } = timelinePositions(items, [{ afterItemId: 'a', type: 'dissolve', duration: 1 }]);
    assert.deepEqual(positions.map((p) => [p.start, p.end]), [[0, 4], [3, 9], [9, 11]]);
    assert.equal(duration, 11);
    assert.equal(positions[0].transitionOut.type, 'dissolve');
    assert.equal(positions[1].transitionIn.duration, 1);
    assert.equal(positions[2].transitionIn, null);
    assert.equal(timelineDuration(items, []), 12);
  });
  test('placeAttachments turns per-clip offsets into timeline times and clamps to the clip', () => {
    const video = [
      { id: 'a', in: 0, out: 4, overlays: [{ id: 'o1', at: 1, in: 0, out: 10 }], music: [{ id: 'm1', at: 0, in: 0, out: 3 }], sfx: [] },
      { id: 'b', in: 10, out: 16, overlays: [], music: [], sfx: [{ id: 's1', at: 2, in: 0, out: 1 }, { id: 's2', at: 9, in: 0, out: 1 }] },
    ];
    const { positions } = timelinePositions(video, [{ afterItemId: 'a', type: 'dissolve', duration: 1 }]);
    const { overlays, audio } = placeAttachments(video, positions);
    assert.deepEqual(overlays.map((o) => [o.itemId, o.start, o.out]), [['a', 1, 3]], 'overlay starts 1 s into clip a and is cut at the clip end');
    assert.deepEqual(audio.map((x) => [x.track, x.itemId, x.start, x.out]), [['music', 'a', 0, 3], ['sfx', 'b', 5, 1]], 'clip b starts at 3 s (1 s overlap); the sfx 9 s in is past the clip and dropped');
  });
  test('attachLegacyTracks moves old track items onto the clip playing at their start', () => {
    const video = [{ id: 'a', in: 0, out: 4 }, { id: 'b', in: 0, out: 6 }];
    const { video: next, moved } = attachLegacyTracks(video, [], [{ id: 'o', asset: 'x', start: 5, in: 0, out: 2 }], [
      { id: 'music', name: 'Music', items: [{ id: 'm', asset: 'y', start: 1, in: 0, out: 8 }] },
      { id: 'sfx', name: 'Sound effects', items: [{ id: 's', asset: 'z', start: 99, in: 0, out: 1 }] },
    ]);
    assert.equal(moved, 3);
    assert.deepEqual(next[0].music.map((m) => [m.id, m.at]), [['m', 1]]);
    assert.deepEqual(next[1].overlays.map((o) => [o.id, o.at]), [['o', 1]]);
    assert.deepEqual(next[1].sfx.map((s) => [s.id, s.at]), [['s', 95]], 'an item after the end lands on the last clip');
    assert.equal('start' in next[1].overlays[0], false);
  });
  test('hideCaptionsDuring drops captions under a hiding overlay and keeps the parts outside it', () => {
    const caps = [
      { start: 0, end: 2, text: 'a b', words: [{ start: 0, end: 1, text: 'a' }, { start: 1, end: 2, text: 'b' }] },
      { start: 3, end: 4, text: 'gone' },
      { start: 4.5, end: 7, text: 'c d e', words: [{ start: 4.5, end: 5, text: 'c' }, { start: 5, end: 6, text: 'd' }, { start: 6, end: 7, text: 'e' }] },
    ];
    const out = hideCaptionsDuring(caps, [[1.5, 5.5]]);
    assert.deepEqual(out.map((c) => [c.start, c.end, c.text]), [[0, 1.5, 'a b'], [5.5, 7, 'd e']]);
    assert.deepEqual(out[0].words.map((w) => w.end), [1, 1.5]);
    assert.deepEqual(out[1].words.map((w) => w.start), [5.5, 6]);
    assert.equal(hideCaptionsDuring(caps, []).length, 3);
  });

  test('shiftCaptions moves words too', () => {
    const [c] = shiftCaptions([{ start: 1, end: 2, text: 'hi', words: [{ start: 1, end: 1.5, text: 'hi' }] }], 10);
    assert.equal(c.start, 11);
    assert.equal(c.words[0].end, 11.5);
  });
});

describe('composition render graph', () => {
  const base = { output: 'out.mp4', width: 720, height: 1280, inputs: ['src.mp4', 'src.mp4', 'music.mp3'], inputRanges: [{ ss: 10, t: 4 }, { ss: 50, t: 6 }, { ss: 0, t: 9 }] };
  test('joins items with xfade + acrossfade when a transition exists, concat otherwise', () => {
    const items = [item('a', 4, { inputIndex: 0 }), item('b', 6, { inputIndex: 1 }), item('c', 2, { inputIndex: 0 })];
    const { args, duration } = buildCompositionArgs({ ...base, items, transitions: [{ afterItemId: 'a', type: 'slideleft', duration: 1 }] });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.equal(duration, 11);
    assert.match(fc, /\[v0\]\[v1\]xfade=transition=slideleft:duration=1:offset=3\[vj1\]/);
    assert.match(fc, /\[a0\]\[a1\]acrossfade=d=1:c1=tri:c2=tri\[aj1\]/);
    assert.match(fc, /\[vj1\]\[v2\]concat=n=2:v=1:a=0\[vj2\]/);
    assert.match(fc, /\[aj1\]\[a2\]concat=n=2:v=0:a=1\[aj2\]/);
    assert.match(fc, /\[i0t\]crop=.*\[i0f\];\[i0f\]scale=720:1280:flags=bicubic,fps=30,format=yuv420p,setsar=1,settb=AVTB\[v0\]/);
    assert.ok(args.includes('[vout]') && args.includes('[aout]'));
    // per-item inputs are seeked on the input side
    assert.deepEqual(args.slice(3, 11), ['-ss', '10', '-t', '4.500', '-i', 'src.mp4', '-ss', '50']);
    assert.equal(args[args.indexOf('-t', args.indexOf('-map')) + 1], '11');
  });
  test('smooth zoom adds per-frame scale expressions on both sides of the cut', () => {
    const items = [item('a', 4, { inputIndex: 0 }), item('b', 6, { inputIndex: 1 })];
    const { args } = buildCompositionArgs({ ...base, items, transitions: [{ afterItemId: 'a', type: 'zoom', duration: 1 }] });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /settb=AVTB,scale=w='iw\*\(1\+0\.180\*clip\(\(t-3\)\/1,0,1\)\)'.*eval=frame,crop=720:1280\[v0\]/);
    assert.match(fc, /scale=w='iw\*\(1\+0\.180\*\(1-clip\(\(t-0\)\/1,0,1\)\)\)'.*\[v1\]/);
    assert.match(fc, /xfade=transition=dissolve/);
  });
  test('silence stands in for muted or silent items so acrossfade/concat always have audio', () => {
    const items = [item('a', 4, { inputIndex: 0, muted: true }), item('b', 6, { inputIndex: 1, hasAudio: false })];
    const { args } = buildCompositionArgs({ ...base, items, transitions: [] });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:4,asetpts=PTS-STARTPTS\[a0\]/);
    assert.match(fc, /anullsrc=.*atrim=0:6.*\[a1\]/);
  });
  test('music, overlays and fades are mixed in on top of the sequence', () => {
    const items = [item('a', 4, { inputIndex: 0 }), item('b', 6, { inputIndex: 1 })];
    const { args } = buildCompositionArgs({
      ...base, items, transitions: [], fadeIn: 0.5, fadeOut: 1, assPath: '/tmp/c.ass',
      audio: [{ inputIndex: 2, in: 0, out: 9, start: 1, volume: 0.4, fadeIn: 1, fadeOut: 2, muted: false, hasAudio: true }],
      overlays: [{ inputIndex: 1, in: 0, out: 3, start: 2, box: { x: 0.5, y: 0.1, w: 0.4, h: 0.3 }, opacity: 0.8, hasAudio: true, muted: true }],
    });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /\[2:a\]atrim=0:9,asetpts=PTS-STARTPTS,aformat=[^,]+,volume=0\.400,afade=t=in:st=0:d=1,afade=t=out:st=7:d=2,adelay=1000\|1000\[m0\]/);
    assert.match(fc, /\[1:v\]trim=0:3,setpts=PTS-STARTPTS\+2\/TB,scale=288:384:flags=bicubic,fps=30,format=yuva420p,colorchannelmixer=aa=0\.800\[o0\]/);
    assert.match(fc, /\[vj1\]\[o0\]overlay=360:128:eof_action=pass:enable='between\(t,2,5\)'\[vo0\]/);
    assert.match(fc, /\[aj1\]\[m0\]amix=inputs=2:normalize=0:duration=first:dropout_transition=0\[amix\]/);
    assert.match(fc, /\[vo0\]fade=t=in:st=0:d=0\.500,fade=t=out:st=9:d=1,subtitles='\/tmp\/c\.ass',format=yuv420p\[vout\]/);
    assert.match(fc, /\[amix\]afade=t=in:st=0:d=0\.500,afade=t=out:st=9:d=1,aresample=async=1\[aout\]/);
  });
  test('smart-framing segments inside an item are rendered with the shared framing chain', () => {
    const split = computeLayout(source, { layout: 'split', aspectRatio: '9:16', resolution: '720p' });
    const items = [item('a', 6, { inputIndex: 0, segments: [{ start: 0, end: 2, layout: lay }, { start: 2, end: 6, layout: split }] })];
    const { args } = buildCompositionArgs({ ...base, items });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /\[i0t\]split=2\[i0p0\]\[i0p1\];\[i0p0\]trim=start=0:end=2,setpts=PTS-STARTPTS\[i0t0\]/);
    assert.match(fc, /\[i0v0\]\[i0v1\]concat=n=2:v=1:a=0\[i0f\]/);
  });
  test('rejects an empty timeline', () => {
    assert.throws(() => buildCompositionArgs({ ...base, items: [] }), /no video items/);
  });
});

describe('composition validation', () => {
  test('accepts a full timeline body and rejects bad ranges', () => {
    const ok = compositionSchema.partial().safeParse({ video: [{ id: 'a1', kind: 'clip', clip: '6b21466b3df9ebe1b257a31d', in: 1, out: 5, music: [{ id: 'm1', asset: '6b21466b3df9ebe1b257a31d', at: 0.5, in: 0, out: 10, fadeOut: 2 }], overlays: [{ id: 'o1', asset: '6b21466b3df9ebe1b257a31d', in: 0, out: 2 }] }], transitions: [{ afterItemId: 'a1', type: 'wipe', duration: 0.5 }] });
    assert.ok(ok.success, JSON.stringify(ok.error?.issues));
    assert.equal(ok.data.video[0].layout, 'inherit');
    assert.equal(ok.data.video[0].overlays[0].at, 0, 'at defaults to the clip start');
    assert.equal(ok.data.video[0].sfx.length, 0);
    const badSub = compositionSchema.partial().safeParse({ video: [{ id: 'a1', kind: 'clip', clip: '6b21466b3df9ebe1b257a31d', in: 1, out: 5, sfx: [{ id: 's', asset: '6b21466b3df9ebe1b257a31d', in: 3, out: 1 }] }] });
    assert.ok(!badSub.success);
    const bad = compositionSchema.partial().safeParse({ video: [{ id: 'a1', kind: 'clip', clip: '6b21466b3df9ebe1b257a31d', in: 5, out: 1 }] });
    assert.ok(!bad.success);
    const badType = compositionSchema.partial().safeParse({ transitions: [{ afterItemId: 'a1', type: 'explode' }] });
    assert.ok(!badType.success);
  });
});
