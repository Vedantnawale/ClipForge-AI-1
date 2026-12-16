import { detectFaces, analyzeFraming } from '../ai/transcription/client.js';
import { detectShots } from '../lib/ffmpeg.js';
import { completeRegions, regionsNeeded, LAYOUT_INFO, LAYOUTS } from '../lib/layout.js';
import { buildShots, planSegments, primarySegment, summarizeSegments } from '../lib/smartFraming.js';
import { storage } from '../lib/storage/index.js';
import { CancelledError, ProcessingError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/**
 * Framing = which layout, and where the people are, for every shot of a clip.
 *
 * Smart framing (the default, preference 'auto'):
 *   1. FFmpeg scene detection finds the camera cuts inside the clip.
 *   2. The AI service samples frames in each shot (OpenCV) and returns the
 *      people with their movement tracks plus a "screen content" score.
 *   3. planSegments picks a layout per shot (fill / split / three /
 *      screenshare / fit) and smooths the tracks so the crop follows the speaker.
 * A fixed preference ('split', ...) is still applied per shot and degrades when
 * a shot has fewer people than the layout needs.
 *
 * If the AI service is old or down, the previous single-detection path runs
 * (one layout, one set of regions for the whole clip), and if that fails too,
 * default positions are used. Segments the user set by hand are marked `manual`
 * and survive automatic re-detection unless `force` is set.
 */

const plainFraming = (f) => (f && typeof f.toObject === 'function' ? f.toObject() : f) || {};

export async function detectRegions(project, clip, layout) {
  const need = regionsNeeded(layout);
  const res = await detectFaces({ videoPath: storage.resolve(project.source.storageKey), start: clip.start, end: clip.end, samples: 8, maxRegions: Math.max(1, need) });
  const faces = (res.faces || []).map((f) => ({ cx: f.cx, cy: f.cy, w: f.w, h: f.h }));
  let regions = faces.slice(0, need);
  let note;
  if (layout === 'fill') {
    regions = faces.length ? [faces.sort((a, b) => b.w * b.h - a.w * a.h)[0]] : [];
    note = faces.length ? `Speaker found; crop follows them (${res.frames_sampled} frames sampled)` : 'No face found; centred crop (adjust position in the editor)';
  } else if (layout === 'fit') {
    regions = [];
    note = 'Whole frame shown';
  } else if (faces.length >= need) {
    note = `${need} ${need === 1 ? 'person' : 'people'} found (${res.frames_sampled} frames sampled)`;
  } else {
    regions = completeRegions(layout, faces);
    note = `Found ${faces.length} of ${need} ${LAYOUT_INFO[layout]?.people === 1 ? 'person' : 'people'}; default positions used for the rest`;
  }
  return { regions, facesFound: faces.length, note };
}

/** Keeps a previous manual segment when the new segment covers (nearly) the same shot. */
export function keepManualSegments(previous, next) {
  const manual = (previous || []).filter((s) => s.manual);
  if (!manual.length) return next;
  return next.map((seg) => {
    const match = manual.find((m) => Math.abs(m.start - seg.start) < 0.25 && Math.abs(m.end - seg.end) < 0.25);
    return match ? { ...match, start: seg.start, end: seg.end } : seg;
  });
}

/** Runs smart framing for the clip. Returns null when the AI service does not offer it. */
export async function smartFraming(project, clip, preference, { cancelToken } = {}) {
  const videoPath = storage.resolve(project.source.storageKey);
  const cuts = await detectShots(videoPath, clip.start, clip.end, {}, { cancelToken });
  const shots = buildShots(cuts, clip.start, clip.end);
  let analysis;
  try {
    analysis = await analyzeFraming({ videoPath, start: clip.start, end: clip.end, shots: shots.map((s) => [s.start, s.end]) });
  } catch (err) {
    if (err instanceof ProcessingError && /\(404\)/.test(err.message)) return null; // older AI service: no per-shot analysis
    throw err;
  }
  const segments = planSegments(analysis, { preference, start: clip.start, end: clip.end });
  if (!segments.length) return null;
  const primary = primarySegment(segments);
  const facesFound = Math.max(0, ...segments.map((s) => s.facesFound || 0));
  const people = facesFound === 0 ? 'no people found' : `${facesFound} ${facesFound === 1 ? 'person' : 'people'}`;
  return {
    segments,
    regions: primary.regions,
    facesFound,
    note: `${shots.length} ${shots.length === 1 ? 'shot' : 'shots'}, ${people}: ${summarizeSegments(segments)} (${analysis.frames_sampled} frames sampled)`,
  };
}

/**
 * Makes sure the clip has framing for `layout` (its preference). Re-detects when
 * forced, when the preference changed, or when no detection has run yet. Does
 * not save the clip.
 */
export async function ensureFraming(project, clip, { force = false, layout, cancelToken } = {}) {
  const want = layout || clip.framing?.layout || project.settings?.layout || 'auto';
  const current = plainFraming(clip.framing);
  if (!force && current.layout === want && (current.manual || current.detectedAt)) return clip.framing;
  const previousSegments = force ? [] : current.segments || [];
  try {
    const smart = await smartFraming(project, clip, want, { cancelToken });
    if (smart) {
      clip.framing = { layout: want, regions: smart.regions, segments: keepManualSegments(previousSegments, smart.segments), manual: false, detectedAt: new Date(), facesFound: smart.facesFound, note: smart.note };
      return clip.framing;
    }
    const fixed = LAYOUTS.includes(want) ? want : 'fill';
    const { regions, facesFound, note } = await detectRegions(project, clip, fixed);
    clip.framing = { layout: want, regions, segments: [], manual: false, detectedAt: new Date(), facesFound, note: `${note}; per-shot framing needs the updated AI service` };
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    logger.warn({ err: err.message, clip: clip._id?.toString() }, 'framing detection failed; using default framing');
    const fixed = LAYOUTS.includes(want) ? want : 'fill';
    clip.framing = { layout: want, regions: fixed === 'fill' || fixed === 'fit' ? [] : completeRegions(fixed, []), segments: [], manual: false, detectedAt: new Date(), facesFound: 0, note: `Face detection unavailable (${String(err.message).slice(0, 140)}); default framing used` };
  }
  return clip.framing;
}
