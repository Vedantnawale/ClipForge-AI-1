import fsp from 'node:fs/promises';
import { config } from '../../config/env.js';
import { Project, Composition, Export } from '../../models/index.js';
import { storage, keys } from '../../lib/storage/index.js';
import { runProcess } from '../../lib/ffmpeg.js';
import { buildCompositionArgs } from '../../lib/timeline.js';
import { buildAss } from '../../lib/captions.js';
import { ProcessingError, CancelledError } from '../../lib/errors.js';
import { romanizeDevanagari } from '../../lib/romanize.js';
import { resolveForRender } from '../../services/compositionService.js';
import { setStage, setProgress } from '../../services/jobService.js';
import { publishEvent } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';

/**
 * Renders a timeline composition with one FFmpeg command (see lib/timeline.js).
 * The preview is the same render at 480p with fast encoder settings, so what
 * the editor plays is exactly what the export will contain.
 */
async function renderComposition({ job, comp, project, outKey, resolution, fast, cancelToken, onProgress }) {
  const plan = await resolveForRender(comp, project, { resolution });
  const assKey = keys.ass(`comp-${comp._id.toString()}-${job._id.toString()}`);
  let assPath = null;
  try {
    if (plan.captionsEnabled && plan.captions.length) {
      await storage.ensureDir(assKey);
      assPath = storage.resolve(assKey);
      await fsp.writeFile(assPath, buildAss(plan.captions, { width: plan.width, height: plan.height }, plan.captionStyle, config.CAPTION_FONT), 'utf8');
    }
    await storage.ensureDir(outKey);
    const { args, duration } = buildCompositionArgs({
      output: storage.resolve(outKey), width: plan.width, height: plan.height,
      items: plan.items, transitions: plan.transitions, overlays: plan.overlays, audio: plan.audio,
      inputs: plan.inputs, inputRanges: plan.inputRanges, fadeIn: plan.fadeIn, fadeOut: plan.fadeOut,
      assPath, format: fast ? 'mp4' : plan.format, fast,
    });
    await runProcess(config.FFMPEG_PATH, args, {
      cancelToken,
      timeoutMs: 3 * 60 * 60_000,
      onProgress: onProgress ? (t) => onProgress(Math.max(0, Math.min(1, t / duration))) : undefined,
    });
    const stat = await storage.stat(outKey);
    if (!(stat.size > 0)) throw new ProcessingError('Rendered file is empty', { code: 'RENDER_EMPTY' });
    return { ...plan, duration, sizeBytes: stat.size };
  } finally {
    if (assPath) await storage.remove(assKey).catch((e) => logger.warn({ err: e.message }, 'ASS cleanup failed'));
  }
}

export async function runCompositionPreview(job, cancelToken) {
  const comp = await Composition.findById(job.payload?.compositionId);
  if (!comp) throw new ProcessingError('Timeline missing', { code: 'COMPOSITION_MISSING' });
  const project = await Project.findById(comp.project);
  if (!project) throw new ProcessingError('Project missing', { code: 'NO_SOURCE' });
  const version = comp.version;
  comp.preview = { ...(comp.preview?.toObject?.() || {}), status: 'rendering', error: undefined };
  await comp.save();
  publishEvent(comp.owner, 'composition:update', comp.toPublic());
  const outKey = keys.compositionPreview(project._id.toString(), comp._id.toString());
  await setStage(job, 'preview', 0, `Rendering timeline preview "${comp.title}"`);
  try {
    const result = await renderComposition({ job, comp, project, outKey, resolution: '480p', fast: true, cancelToken, onProgress: (p) => setProgress(job, p * 100).catch(() => {}) });
    const fresh = await Composition.findById(comp._id);
    if (!fresh) return { cancelled: true };
    fresh.preview = { status: 'ready', storageKey: outKey, renderedAt: new Date(), version, error: undefined };
    await fresh.save();
    publishEvent(fresh.owner, 'composition:update', fresh.toPublic());
    return { duration: result.duration, sizeBytes: result.sizeBytes };
  } catch (err) {
    const fresh = await Composition.findById(comp._id);
    if (fresh) {
      fresh.preview = { ...(fresh.preview?.toObject?.() || {}), status: err instanceof CancelledError ? 'none' : 'failed', error: err instanceof CancelledError ? undefined : err.message?.slice(0, 500) };
      await fresh.save();
      publishEvent(fresh.owner, 'composition:update', fresh.toPublic());
    }
    throw err;
  }
}

export async function runCompositionExport(job, cancelToken) {
  const exp = await Export.findById(job.payload?.exportId);
  if (!exp) throw new ProcessingError('Export record missing', { code: 'EXPORT_MISSING' });
  const comp = await Composition.findById(exp.composition);
  const project = comp ? await Project.findById(comp.project) : null;
  if (!comp || !project) throw new ProcessingError('Timeline or project missing', { code: 'NO_SOURCE' });
  exp.status = 'processing';
  exp.startedAt = new Date();
  exp.attempts += 1;
  exp.error = undefined;
  await exp.save();
  publishEvent(exp.owner, 'export:update', exp.toPublic());
  const format = comp.format === 'webm' ? 'webm' : 'mp4';
  const outKey = keys.exportFile(project._id.toString(), exp._id.toString(), format);
  await setStage(job, 'render', 0, `Rendering timeline "${comp.title}" (${comp.video.length} items, ${comp.aspectRatio}, ${comp.resolution}, ${format})`);
  try {
    const result = await renderComposition({
      job, comp, project, outKey, resolution: comp.resolution, fast: false, cancelToken,
      onProgress: (p) => {
        setProgress(job, p * 100).catch(() => {});
        const pct = Math.round(p * 100);
        if (pct !== exp.progress && pct % 5 === 0) { exp.progress = pct; Export.updateOne({ _id: exp._id }, { $set: { progress: pct } }).catch(() => {}); publishEvent(exp.owner, 'export:update', exp.toPublic()); }
      },
    });
    const base = romanizeDevanagari(`${project.title}-${comp.title}`).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'timeline';
    exp.status = 'completed';
    exp.progress = 100;
    exp.storageKey = outKey;
    exp.fileName = `${base}-${exp._id.toString().slice(-6)}.${format}`;
    exp.sizeBytes = result.sizeBytes;
    exp.width = result.width;
    exp.height = result.height;
    exp.duration = Math.round(result.duration * 1000) / 1000;
    exp.finishedAt = new Date();
    await exp.save();
    publishEvent(exp.owner, 'export:update', exp.toPublic());
    return { exportId: exp._id.toString(), sizeBytes: result.sizeBytes, width: result.width, height: result.height };
  } catch (err) {
    exp.status = err instanceof CancelledError ? 'cancelled' : 'failed';
    exp.error = err.message?.slice(0, 1000);
    exp.finishedAt = new Date();
    await exp.save();
    publishEvent(exp.owner, 'export:update', exp.toPublic());
    await storage.remove(outKey).catch(() => {});
    throw err;
  }
}
