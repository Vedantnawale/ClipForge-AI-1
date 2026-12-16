import { LAYOUTS, regionsNeeded } from './layout.js';

/**
 * Smart framing: turns the AI service's per-shot analysis (persons with time
 * tracks, screen score) into framing segments, each with a layout, regions and
 * smoothed tracks so the crop can follow a person. Pure functions; unit-tested.
 *
 * A segment = one shot of the source (between two camera cuts). Layouts only
 * change at cuts, so the output never jumps mid-shot.
 */

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** Merges FFmpeg scene-cut timestamps into shots [{start,end}] inside [start,end]. */
export function buildShots(cuts, start, end, { minShot = 0.8, mergeWithin = 0.5 } = {}) {
  const merged = [];
  for (const c of [...cuts].sort((a, b) => a - b)) {
    if (!(c > start && c < end)) continue;
    if (merged.length && c - merged[merged.length - 1] < mergeWithin) continue;
    merged.push(c);
  }
  const bounds = [start];
  for (const c of merged) {
    if (c - bounds[bounds.length - 1] >= minShot && end - c >= minShot) bounds.push(c);
  }
  bounds.push(end);
  const shots = [];
  for (let i = 0; i < bounds.length - 1; i += 1) shots.push({ start: bounds[i], end: bounds[i + 1] });
  return shots;
}

/** Picks the layout for one analysed shot given the user's preference ('auto' or a fixed layout). */
export function chooseLayout(shot, preference = 'auto', { screenThreshold = 0.5, splitGap = 0.22 } = {}) {
  const persons = shot.persons || [];
  const n = persons.length;
  const screen = (shot.screen || 0) >= screenThreshold;
  const reasons = [];
  let layout;
  if (preference !== 'auto' && LAYOUTS.includes(preference)) {
    const need = regionsNeeded(preference);
    if (preference === 'screenshare') layout = n >= 1 ? 'screenshare' : 'fit';
    else if (preference === 'fit' || preference === 'fill') layout = preference;
    else if (n >= need) layout = preference;
    else if (n === 2 && preference === 'three') layout = 'split';
    else if (n === 1) layout = 'fill';
    else layout = screen ? 'fit' : 'fill';
    if (layout !== preference) reasons.push(`${preference} needs ${need} ${need === 1 ? 'person' : 'people'}, found ${n}`);
  } else if (n >= 1 && screen) {
    layout = 'screenshare'; reasons.push('screen content with a webcam');
  } else if (n === 0) {
    layout = screen ? 'fit' : 'fill'; reasons.push(screen ? 'screen content, no people' : 'no face found');
  } else if (n >= 3) {
    layout = 'three'; reasons.push('three people');
  } else if (n === 2) {
    const gap = Math.abs(persons[0].cx - persons[1].cx);
    if (gap >= splitGap) { layout = 'split'; reasons.push('two people apart'); } else { layout = 'fill'; reasons.push('two people close together'); }
  } else {
    layout = 'fill'; reasons.push('one person');
  }
  return { layout, reason: reasons.join('; ') };
}

/** Two-pass moving average over `window` seconds, then a dead zone so tiny jitter does not move the crop. */
export function smoothTrack(track, { window = 1.5, deadZone = 0.04 } = {}) {
  if (!track?.length) return [];
  const pts = [...track].sort((a, b) => a.t - b.t);
  const avg = (arr) => arr.map((p) => {
    let sx = 0, sy = 0, k = 0;
    for (let j = 0; j < arr.length; j += 1) {
      if (Math.abs(arr[j].t - p.t) <= window / 2) { sx += arr[j].cx; sy += arr[j].cy; k += 1; }
    }
    return { ...p, cx: sx / k, cy: sy / k };
  });
  const smooth = avg(avg(pts));
  const out = [];
  let last = null;
  for (const p of smooth) {
    if (last && Math.abs(p.cx - last.cx) < deadZone && Math.abs(p.cy - last.cy) < deadZone) { out.push({ ...p, cx: last.cx, cy: last.cy }); continue; }
    last = { cx: p.cx, cy: p.cy };
    out.push({ ...p, cx: last.cx, cy: last.cy });
  }
  return out;
}

/** Decimates a smoothed track to keyframes at least `minGap` seconds apart (always keeps first and last). */
export function trackKeyframes(track, { minGap = 0.5, maxKeys = 40 } = {}) {
  if (!track?.length) return [];
  const keys = [track[0]];
  for (let i = 1; i < track.length - 1; i += 1) {
    const prev = keys[keys.length - 1];
    const p = track[i];
    if (p.t - prev.t >= minGap && (Math.abs(p.cx - prev.cx) > 0.001 || Math.abs(p.cy - prev.cy) > 0.001)) keys.push(p);
  }
  if (track.length > 1) keys.push(track[track.length - 1]);
  let out = keys.map((k) => ({ t: Math.round(k.t * 1000) / 1000, cx: Math.round(k.cx * 10000) / 10000, cy: Math.round(k.cy * 10000) / 10000 }));
  while (out.length > maxKeys) out = out.filter((_, i) => i % 2 === 0 || i === out.length - 1);
  // collapse a track that never moves to a single point
  if (out.every((k) => Math.abs(k.cx - out[0].cx) < 0.001 && Math.abs(k.cy - out[0].cy) < 0.001)) return [out[0]];
  return out;
}

function personRegion(p) {
  return { cx: clamp(p.cx, 0, 1), cy: clamp(p.cy, 0, 1), w: clamp(p.w || 0.15, 0.02, 1), h: clamp(p.h || 0.28, 0.02, 1) };
}

/** Region spanning two people (for fill when they sit close together). */
function unionRegion(a, b) {
  const left = Math.min(a.cx - a.w / 2, b.cx - b.w / 2), right = Math.max(a.cx + a.w / 2, b.cx + b.w / 2);
  const top = Math.min(a.cy - a.h / 2, b.cy - b.h / 2), bottom = Math.max(a.cy + a.h / 2, b.cy + b.h / 2);
  return { cx: (left + right) / 2, cy: (top + bottom) / 2, w: right - left, h: bottom - top };
}

/**
 * People seen in enough of the shot's frames to count (drops hands, mics and
 * one-off false positives), biggest and most persistent first.
 */
export function strongPersons(shot, { minShare = 0.4 } = {}) {
  const frames = shot.frames || 0;
  const need = Math.max(1, Math.ceil(frames * minShare));
  return [...(shot.persons || [])]
    .filter((p) => (p.hits || 0) >= need)
    .sort((a, b) => (b.hits || 0) * Math.sqrt(b.w * b.h) - (a.hits || 0) * Math.sqrt(a.w * a.h));
}

/**
 * Builds framing segments from the analysis: one per shot, with layout, regions and tracks.
 * @param analysis {shots:[{start,end,persons:[{cx,cy,w,h,hits,track}],screen,motion}]}
 */
export function planSegments(analysis, { preference = 'auto', start, end } = {}) {
  const segments = [];
  for (const shot of analysis?.shots || []) {
    const s = clamp(shot.start, start ?? shot.start, end ?? shot.end), e = clamp(shot.end, start ?? shot.start, end ?? shot.end);
    if (!(e > s)) continue;
    const persons = strongPersons(shot);
    const { layout, reason } = chooseLayout({ ...shot, persons }, preference);
    let regions = [];
    let tracks = [];
    const byX = (arr) => [...arr].sort((a, b) => a.cx - b.cx);
    if (layout === 'fill') {
      if (persons.length === 1 || (persons.length >= 2 && Math.abs(persons[0].cx - persons[1].cx) >= 0.22)) {
        regions = [personRegion(persons[0])];
        tracks = [trackKeyframes(smoothTrack(persons[0].track))];
      } else if (persons.length >= 2) {
        regions = [unionRegion(personRegion(persons[0]), personRegion(persons[1]))];
        tracks = [[]];
      }
    } else if (layout === 'split' || layout === 'three') {
      const chosen = byX(persons.slice(0, regionsNeeded(layout)));
      regions = chosen.map(personRegion);
      tracks = chosen.map((p) => trackKeyframes(smoothTrack(p.track)));
    } else if (layout === 'screenshare') {
      regions = persons.length ? [personRegion(persons[0])] : [];
      tracks = persons.length ? [trackKeyframes(smoothTrack(persons[0].track))] : [];
    }
    segments.push({ start: Math.round(s * 1000) / 1000, end: Math.round(e * 1000) / 1000, layout, regions, tracks, manual: false, note: reason, facesFound: persons.length, screen: shot.screen || 0 });
  }
  return mergeSameSegments(segments);
}

/** Adjacent segments with the same layout and (nearly) the same regions become one, keeping both tracks. */
function mergeSameSegments(segments) {
  const out = [];
  for (const seg of segments) {
    const prev = out[out.length - 1];
    if (prev && prev.layout === seg.layout && prev.regions.length === seg.regions.length && prev.regions.every((r, i) => Math.abs(r.cx - seg.regions[i].cx) < 0.06 && Math.abs(r.cy - seg.regions[i].cy) < 0.06)) {
      prev.end = seg.end;
      prev.tracks = prev.tracks.map((t, i) => [...(t || []), ...((seg.tracks || [])[i] || [])]);
      prev.facesFound = Math.max(prev.facesFound, seg.facesFound);
      continue;
    }
    out.push({ ...seg, tracks: (seg.tracks || []).map((t) => [...(t || [])]) });
  }
  return out;
}

/** The segment that covers most of the clip: used as the clip-level layout/regions for older code paths and the gallery badge. */
export function primarySegment(segments) {
  if (!segments?.length) return null;
  return [...segments].sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
}

/** Human summary such as "split 62% · fill 38%" for the framing note. */
export function summarizeSegments(segments) {
  if (!segments?.length) return '';
  const total = segments.reduce((s, x) => s + (x.end - x.start), 0) || 1;
  const by = {};
  for (const s of segments) by[s.layout] = (by[s.layout] || 0) + (s.end - s.start);
  return Object.entries(by).sort((a, b) => b[1] - a[1]).map(([l, d]) => `${l} ${Math.round((d / total) * 100)}%`).join(' · ');
}
