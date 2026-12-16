import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildShots, chooseLayout, smoothTrack, trackKeyframes, planSegments, strongPersons, primarySegment, summarizeSegments } from '../src/lib/smartFraming.js';
import { computeLayout, computeLayoutAt, computeSegmentLayout, trackAt, regionsAt, segmentAt, layoutAt, LAYOUTS, LAYOUT_CHOICES } from '../src/lib/layout.js';
import { buildRenderArgs, keyframeExpr, parseSceneCuts } from '../src/lib/ffmpeg.js';
import { renderPlan } from '../src/queues/processors/renderProcessor.js';
import { keepManualSegments } from '../src/services/framingService.js';
import { snapshotFraming } from '../src/services/exportService.js';

const source = { width: 1920, height: 1080 };
const person = (cx, cy, hits, track) => ({ cx, cy, w: 0.16, h: 0.3, hits, track: track || [{ t: 0, cx, cy, w: 0.16, h: 0.3 }] });

describe('smart framing: shots', () => {
  test('buildShots merges clustered cuts and drops shots shorter than the minimum', () => {
    const shots = buildShots([1.849, 1.916, 1.933, 4.6, 4.9, 47.9], 0, 48.18);
    assert.deepEqual(shots.map((s) => [s.start, s.end]), [[0, 1.849], [1.849, 4.6], [4.6, 48.18]]);
    assert.deepEqual(buildShots([], 10, 20), [{ start: 10, end: 20 }]);
    assert.deepEqual(buildShots([5, 30], 10, 20), [{ start: 10, end: 20 }]);
  });
  test('parseSceneCuts reads showinfo timestamps', () => {
    assert.deepEqual(parseSceneCuts('[Parsed_showinfo_2] n:0 pts:123 pts_time:1.849 pos:1\nnoise\n[Parsed_showinfo_2] n:1 pts:456 pts_time:4.6 pos:2'), [1.849, 4.6]);
  });
});

describe('smart framing: layout choice', () => {
  test('auto picks the layout from the people and screen score', () => {
    assert.equal(chooseLayout({ persons: [person(0.5, 0.4, 10)], screen: 0.3 }).layout, 'fill');
    assert.equal(chooseLayout({ persons: [person(0.25, 0.4, 10), person(0.75, 0.4, 10)], screen: 0.3 }).layout, 'split');
    assert.equal(chooseLayout({ persons: [person(0.45, 0.4, 10), person(0.55, 0.4, 10)], screen: 0.3 }).layout, 'fill');
    assert.equal(chooseLayout({ persons: [person(0.2, 0.4, 10), person(0.5, 0.4, 10), person(0.8, 0.4, 10)], screen: 0.3 }).layout, 'three');
    assert.equal(chooseLayout({ persons: [person(0.85, 0.8, 10)], screen: 0.7 }).layout, 'screenshare');
    assert.equal(chooseLayout({ persons: [], screen: 0.7 }).layout, 'fit');
    assert.equal(chooseLayout({ persons: [], screen: 0.2 }).layout, 'fill');
  });
  test('a fixed preference degrades per shot when people are missing', () => {
    assert.equal(chooseLayout({ persons: [person(0.5, 0.4, 10)], screen: 0.3 }, 'split').layout, 'fill');
    assert.equal(chooseLayout({ persons: [person(0.25, 0.4, 10), person(0.75, 0.4, 10)], screen: 0.3 }, 'split').layout, 'split');
    assert.equal(chooseLayout({ persons: [person(0.25, 0.4, 10), person(0.75, 0.4, 10)], screen: 0.3 }, 'three').layout, 'split');
    assert.equal(chooseLayout({ persons: [], screen: 0.3 }, 'screenshare').layout, 'fit');
    assert.equal(chooseLayout({ persons: [], screen: 0.3 }, 'fit').layout, 'fit');
    assert.match(chooseLayout({ persons: [person(0.5, 0.4, 10)] }, 'split').reason, /needs 2 people, found 1/);
  });
  test('strongPersons drops detections seen in few frames', () => {
    const shot = { frames: 28, persons: [person(0.5, 0.7, 9), person(0.5, 0.35, 28)] };
    const strong = strongPersons(shot);
    assert.equal(strong.length, 1);
    assert.equal(strong[0].cy, 0.35);
  });
});

describe('smart framing: tracks', () => {
  test('smoothTrack removes jitter and keeps real movement', () => {
    const jitter = Array.from({ length: 10 }, (_, i) => ({ t: i * 0.5, cx: 0.5 + (i % 2 ? 0.01 : -0.01), cy: 0.4 }));
    const sm = smoothTrack(jitter);
    assert.ok(sm.every((p) => Math.abs(p.cx - 0.5) < 0.005));
    assert.deepEqual(trackKeyframes(sm).length, 1);
    const move = Array.from({ length: 11 }, (_, i) => ({ t: i * 0.5, cx: 0.3 + i * 0.03, cy: 0.4 }));
    const keys = trackKeyframes(smoothTrack(move));
    assert.ok(keys.length >= 3);
    assert.ok(keys[keys.length - 1].cx > keys[0].cx + 0.15);
  });
  test('trackAt interpolates and clamps', () => {
    const track = [{ t: 1, cx: 0.2, cy: 0.5 }, { t: 3, cx: 0.6, cy: 0.5 }];
    assert.deepEqual(trackAt(track, 0), { cx: 0.2, cy: 0.5 });
    assert.ok(Math.abs(trackAt(track, 2).cx - 0.4) < 1e-9);
    assert.deepEqual(trackAt(track, 9), { cx: 0.6, cy: 0.5 });
    assert.equal(trackAt([], 1), null);
  });
});

describe('smart framing: segments', () => {
  const analysis = {
    frames_sampled: 40,
    shots: [
      { start: 10, end: 14, frames: 8, screen: 0.3, persons: [person(0.5, 0.35, 8, [{ t: 10.25, cx: 0.4, cy: 0.35 }, { t: 12, cx: 0.5, cy: 0.35 }, { t: 13.75, cx: 0.6, cy: 0.35 }])] },
      { start: 14, end: 20, frames: 12, screen: 0.3, persons: [person(0.25, 0.4, 12), person(0.75, 0.4, 12)] },
      { start: 20, end: 22, frames: 4, screen: 0.7, persons: [] },
      { start: 22, end: 26, frames: 8, screen: 0.3, persons: [person(0.26, 0.4, 8), person(0.74, 0.4, 8)] },
    ],
  };
  test('planSegments gives one segment per shot and merges equal neighbours', () => {
    const segs = planSegments(analysis, { preference: 'auto', start: 10, end: 26 });
    assert.deepEqual(segs.map((s) => [s.start, s.end, s.layout]), [[10, 14, 'fill'], [14, 20, 'split'], [20, 22, 'fit'], [22, 26, 'split']]);
    assert.equal(segs[0].regions.length, 1);
    assert.ok(segs[0].tracks[0].length >= 2, 'moving person keeps a track');
    assert.equal(segs[1].regions[0].cx, 0.25, 'split regions are left to right');
    assert.equal(segs[2].regions.length, 0);
    assert.equal(primarySegment(segs).layout, 'split');
    assert.equal(summarizeSegments(segs), 'split 63% · fill 25% · fit 13%');
    const merged = planSegments({ shots: [analysis.shots[1], { ...analysis.shots[3], start: 20, end: 26 }] }, { start: 14, end: 26 });
    assert.equal(merged.length, 1);
    assert.equal(merged[0].end, 26);
  });
  test('a fixed preference is applied per shot and degrades', () => {
    const segs = planSegments(analysis, { preference: 'split', start: 10, end: 26 });
    assert.deepEqual(segs.map((s) => s.layout), ['fill', 'split', 'fit', 'split']);
    assert.deepEqual(planSegments(analysis, { preference: 'fit' }).map((s) => s.layout), ['fit']);
  });
  test('segmentAt / regionsAt / layoutAt follow the time', () => {
    const segs = planSegments(analysis, { preference: 'auto', start: 10, end: 26 });
    const framing = { layout: 'auto', segments: segs };
    assert.equal(segmentAt(segs, 15).layout, 'split');
    assert.equal(segmentAt(segs, 5).layout, 'fill');
    assert.equal(segmentAt(segs, 99).layout, 'split');
    assert.equal(layoutAt(framing, 21), 'fit');
    assert.equal(layoutAt({ layout: 'auto', segments: [] }, 21), 'fill');
    const early = regionsAt(segs[0], 10)[0].cx, late = regionsAt(segs[0], 14)[0].cx;
    assert.ok(late > early, 'region centre moves along the track');
    assert.equal(computeLayoutAt(source, framing, 15, { aspectRatio: '9:16' }).layout, 'split');
    assert.equal(computeLayoutAt(source, { layout: 'three', regions: [] }, 15, { aspectRatio: '9:16' }).layout, 'three');
  });
  test('keepManualSegments keeps hand-set shots that still match', () => {
    const prev = [{ start: 14, end: 20, layout: 'fill', regions: [{ cx: 0.3, cy: 0.4, w: 0.2, h: 0.3 }], manual: true, tracks: [] }];
    const next = planSegments(analysis, { preference: 'auto', start: 10, end: 26 });
    const kept = keepManualSegments(prev, next);
    assert.equal(kept[1].layout, 'fill');
    assert.equal(kept[1].manual, true);
    assert.equal(kept[0].manual, false);
  });
});

describe('fit layout and animated crops', () => {
  test('LAYOUTS has fit and LAYOUT_CHOICES adds auto', () => {
    assert.ok(LAYOUTS.includes('fit'));
    assert.deepEqual(LAYOUT_CHOICES[0], 'auto');
  });
  test('fit letterboxes the whole frame over a blurred copy', () => {
    const lay = computeLayout(source, { layout: 'fit', aspectRatio: '9:16', resolution: '720p' });
    assert.equal(lay.bands.length, 1);
    assert.equal(lay.bands[0].mode, 'fitblur');
    assert.deepEqual(lay.bands[0].crop, { x: 0, y: 0, w: 1920, h: 1080 });
    assert.equal(lay.bands[0].scaled.w, lay.width);
    assert.ok(lay.bands[0].scaled.h < lay.height);
    const args = buildRenderArgs({ input: 'i', output: 'o', start: 0, end: 2, layout: lay });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /split=2\[s0\]\[g0\]/);
    assert.match(fc, /boxblur/);
    assert.match(fc, /overlay=0:\d+,setsar=1\[v\]/);
  });
  test('computeSegmentLayout attaches crop keyframes relative to the time origin', () => {
    const seg = { start: 10, end: 14, layout: 'fill', regions: [{ cx: 0.4, cy: 0.35, w: 0.16, h: 0.3 }], tracks: [[{ t: 10, cx: 0.3, cy: 0.35 }, { t: 12, cx: 0.5, cy: 0.35 }, { t: 14, cx: 0.7, cy: 0.35 }]] };
    const lay = computeSegmentLayout(source, seg, { aspectRatio: '9:16', resolution: '720p' }, 10);
    const keys = lay.bands[0].keyframes;
    assert.ok(keys.length >= 3);
    assert.equal(keys[0].t, 0);
    assert.ok(keys[keys.length - 1].x > keys[0].x);
    const still = computeSegmentLayout(source, { ...seg, tracks: [[{ t: 10, cx: 0.4, cy: 0.35 }]] }, { aspectRatio: '9:16' }, 10);
    assert.equal(still.bands[0].keyframes, undefined);
  });
  test('keyframeExpr builds a piecewise-linear expression in t', () => {
    assert.equal(keyframeExpr([{ t: 0, x: 5 }], (k) => k.x), '5');
    assert.equal(keyframeExpr([{ t: 0, x: 5 }, { t: 2, x: 5 }], (k) => k.x), '5');
    assert.equal(keyframeExpr([{ t: 0, x: 0 }, { t: 1, x: 200 }], (k) => k.x), 'if(lt(t,1),0+(200)*(t-0)/1,200)');
  });
  test('buildRenderArgs renders segments with trim + concat and moving crops in the simple path', () => {
    const fill = computeLayout(source, { layout: 'fill', aspectRatio: '9:16', resolution: '720p' });
    fill.bands[0].keyframes = [{ t: 0, x: 100, y: 0 }, { t: 2, x: 300, y: 0 }];
    const simple = buildRenderArgs({ input: 'i', output: 'o', start: 0, end: 4, segments: [{ start: 0, end: 4, layout: fill }] });
    const vf = simple[simple.indexOf('-vf') + 1];
    assert.match(vf, /^crop=\d+:\d+:x='if\(lt\(t,2\),100\+\(200\)\*\(t-0\)\/2,300\)':y='0',/);
    const split = computeLayout(source, { layout: 'split', aspectRatio: '9:16', resolution: '720p' });
    const args = buildRenderArgs({ input: 'i', output: 'o', start: 5, end: 15, segments: [{ start: 0, end: 4, layout: fill }, { start: 4, end: 10, layout: split }], assPath: '/tmp/a.ass' });
    const fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /^\[0:v\]split=2\[p0\]\[p1\];\[p0\]trim=start=0:end=4,setpts=PTS-STARTPTS\[t0\];\[t0\]crop=.*\[v0\];\[p1\]trim=start=4:end=10,setpts=PTS-STARTPTS\[t1\];\[t1\]split=2\[q1s0\]\[q1s1\];.*vstack=inputs=2,setsar=1\[v1\];\[v0\]\[v1\]concat=n=2:v=1:a=0\[v\];\[v\]subtitles='.*',format=yuv420p\[vout\]$/);
    assert.ok(args.includes('0:a:0'));
  });
});

describe('render plan', () => {
  const segs = [
    { start: 10, end: 14, layout: 'fill', regions: [{ cx: 0.4, cy: 0.35, w: 0.16, h: 0.3 }], tracks: [] },
    { start: 14, end: 20, layout: 'split', regions: [{ cx: 0.25, cy: 0.4, w: 0.16, h: 0.3 }, { cx: 0.75, cy: 0.4, w: 0.16, h: 0.3 }], tracks: [] },
  ];
  test('clamps segments to the render range and fills gaps', () => {
    const plan = renderPlan(source, { layout: 'auto', segments: segs }, { start: 12, end: 22, aspectRatio: '9:16', resolution: '720p' });
    assert.deepEqual(plan.segments.map((s) => [s.start, s.end, s.layout.layout]), [[0, 2, 'fill'], [2, 8, 'split'], [8, 10, 'split']]);
    assert.equal(plan.layout.width, 608); // 1080p source cropped to 9:16 is 608 wide; never upscaled
    const none = renderPlan(source, { layout: 'split', regions: [], segments: [] }, { start: 12, end: 22, aspectRatio: '9:16', resolution: '720p' });
    assert.equal(none.segments, null);
    assert.equal(none.layout.layout, 'split');
    const auto = renderPlan(source, { layout: 'auto', regions: [], segments: [] }, { start: 12, end: 22, aspectRatio: '9:16' });
    assert.equal(auto.layout.layout, 'fill');
  });
  test('snapshotFraming keeps segments unless the override repositions the clip', () => {
    const clip = { layout: 'auto', regions: [], segments: segs };
    assert.equal(snapshotFraming(clip, undefined).segments.length, 2);
    assert.equal(snapshotFraming(clip, { layout: 'auto' }).segments.length, 2);
    assert.equal(snapshotFraming(clip, { layout: 'split' }).segments.length, 0);
    assert.equal(snapshotFraming(clip, { layout: 'auto', regions: [{ cx: 0.5, cy: 0.5, w: 0.2, h: 0.3 }], manual: true }).segments.length, 0);
  });
});
