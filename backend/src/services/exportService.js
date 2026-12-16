import crypto from 'node:crypto';
import { Export, Project, Clip } from '../models/index.js';
import { createJob } from './jobService.js';
import { enqueue } from '../queues/index.js';
import { publishEvent } from '../lib/events.js';
import { conflict } from '../lib/errors.js';

/**
 * Creates an Export record + render job for a clip. `overrides` may contain
 * editor settings, a custom range and edited captions; they are snapshotted so
 * later edits to the clip do not change what this export renders.
 */
/**
 * Framing stored with the export. An override from the editor keeps the clip's
 * per-shot segments unless it changes the layout preference or places regions
 * by hand (then it is a whole-clip manual framing).
 */
export function snapshotFraming(current, override) {
  const base = current || { layout: 'auto', regions: [], segments: [] };
  if (!override) return base;
  const samePreference = !override.layout || override.layout === base.layout;
  if (override.regions?.length || !samePreference) return { ...override, segments: override.segments || [] };
  return { ...base, ...override, segments: override.segments || base.segments || [] };
}

export async function createExport(clip, overrides = {}, { batchId } = {}) {
  const project = await Project.findById(clip.project);
  if (!project?.source) throw conflict('Project source is missing');
  const inFlight = await Export.findOne({ clip: clip._id, status: { $in: ['queued', 'processing'] } });
  if (inFlight) throw conflict('An export for this clip is already in progress', { exportId: inFlight._id.toString() });

  const settings = {
    start: overrides.start ?? clip.start,
    end: overrides.end ?? clip.end,
    editor: { ...clip.editor.toObject(), ...(overrides.editor || {}) },
    captions: overrides.captions || clip.captions,
    framing: snapshotFraming(clip.framing?.toObject ? clip.framing.toObject() : clip.framing, overrides.framing),
    transcriptDisplay: overrides.transcriptDisplay || project.settings.transcriptDisplay,
  };
  const exp = await Export.create({ owner: clip.owner, project: clip.project, clip: clip._id, batchId, status: 'queued', clipTitle: clip.title, settings });
  const job = await createJob({ owner: clip.owner, project: clip.project, type: 'export', payload: { exportId: exp._id.toString() }, queueName: 'render' });
  exp.job = job._id;
  await exp.save();
  await enqueue('render', 'export', job);
  publishEvent(exp.owner, 'export:update', exp.toPublic());
  return exp;
}

export async function createBatchExport(clips, overrides = {}) {
  const batchId = crypto.randomUUID();
  const exports = [];
  const skipped = [];
  const { extendedClipComposition, createCompositionExport } = await import('./compositionService.js');
  for (const clip of clips) {
    try {
      // a clip with overlays / music / sound effects renders its own timeline (editor overrides apply to bare clips only)
      const comp = Object.keys(overrides?.editor || {}).length === 0 ? await extendedClipComposition(clip) : null;
      exports.push(comp ? await createCompositionExport(comp) : await createExport(clip, overrides, { batchId }));
    } catch (err) {
      skipped.push({ clipId: clip._id.toString(), reason: err.message });
    }
  }
  return { batchId, exports, skipped };
}

/** Retry = new export with the same snapshot settings. */
export async function retryExport(exp) {
  if (!['failed', 'cancelled'].includes(exp.status)) throw conflict('Only failed or cancelled exports can be retried');
  if (exp.composition) {
    const { Composition } = await import('../models/index.js');
    const { createCompositionExport } = await import('./compositionService.js');
    const comp = await Composition.findById(exp.composition);
    if (!comp) throw conflict('The timeline for this export no longer exists');
    return createCompositionExport(comp);
  }
  const clip = await Clip.findById(exp.clip);
  if (!clip) throw conflict('The clip for this export no longer exists');
  const s = exp.settings || {};
  return createExport(clip, { start: s.start, end: s.end, editor: s.editor, captions: s.captions, framing: s.framing, transcriptDisplay: s.transcriptDisplay }, { batchId: exp.batchId });
}
