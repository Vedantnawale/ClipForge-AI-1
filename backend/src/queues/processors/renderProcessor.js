import fsp from 'node:fs/promises';
import { config } from '../../config/env.js';
import { Project, Clip, Export } from '../../models/index.js';
import { storage, keys } from '../../lib/storage/index.js';
import { renderClip } from '../../lib/ffmpeg.js';
import { renderPlan } from '../../lib/layout.js';

export { renderPlan };
import { buildAssLayers } from '../../lib/captions.js';
import { faceZonesFor } from '../../../../shared/captions/plan.js';
import { resolveScene } from '../../../../shared/themes/effects.js';
import { captionsRelativeTo, validateRange } from '../../lib/time.js';
import { ProcessingError, CancelledError } from '../../lib/errors.js';
import { resolveDisplay, applyDisplay } from '../../lib/display.js';
import { romanizeDevanagari } from '../../lib/romanize.js';
import { ensureFraming } from '../../services/framingService.js';
import { setStage, setProgress, log } from '../../services/jobService.js';
import { publishEvent } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';

const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);

/**
 * Writes the caption files for a render. Returns `{ assPath, assBackPath }`:
 * the captions burned over the picture and, for a card scene, the ones that
 * go behind the picture card (each null when there is nothing to burn).
 */
async function writeCaptions({ project, captions, start, end, editor, layout, faceLayout, assKey, displayOverride }) {
  const none = { assPath: null, assBackPath: null };
  if (!editor.captionsEnabled) return none;
  const display = resolveDisplay(project, displayOverride);
  const rel = applyDisplay(captionsRelativeTo(captions, start, end), display);
  if (!rel.length) return none;
  const card = resolveScene(plain(editor.theme)?.scene).type === 'card';
  const { front, back } = buildAssLayers(rel, layout, plain(editor.captionStyle), config.CAPTION_FONT, [], { faces: card ? [] : faceZonesFor(faceLayout || layout), card });
  await storage.ensureDir(assKey);
  const assPath = storage.resolve(assKey);
  await fsp.writeFile(assPath, front, 'utf8');
  let assBackPath = null;
  if (back) { assBackPath = storage.resolve(backKey(assKey)); await fsp.writeFile(assBackPath, back, 'utf8'); }
  return { assPath, assBackPath };
}
const backKey = (assKey) => assKey.replace(/\.ass$/, '.back.ass');
const removeCaptions = (assKey) => Promise.all([storage.remove(assKey).catch(() => {}), storage.remove(backKey(assKey)).catch(() => {})]);

/**
 * Previews: a fast, low-res (480p) version of what the export will look like,
 * including the layout and the animated captions, so the gallery and the
 * editor show the real thing.
 */
export async function runPreview(job, cancelToken) {
  const project = await Project.findById(job.project);
  if (!project?.source?.storageKey) throw new ProcessingError('Project or source missing', { code: 'NO_SOURCE' });
  const clipIds = job.payload?.clipIds || [];
  const clips = await Clip.find({ _id: { $in: clipIds }, project: project._id });
  const sourcePath = storage.resolve(project.source.storageKey);
  const total = clips.length || 1;
  let done = 0, failed = 0;
  await setStage(job, 'preview', 0, `Rendering ${clips.length} previews`);

  for (const clip of clips) {
    if (await cancelToken.isCancelled()) throw new CancelledError();
    clip.preview = { status: 'rendering' };
    await clip.save();
    publishEvent(project.owner, 'clip:update', clip.toPublic());
    const key = keys.preview(project._id.toString(), clip._id.toString());
    const assKey = keys.ass(`preview-${clip._id.toString()}`);
    let cap = { assPath: null, assBackPath: null };
    try {
      const hadFraming = Boolean(clip.framing?.detectedAt || clip.framing?.manual);
      await ensureFraming(project, clip);
      if (!hadFraming) await log(job, 'info', `"${clip.title}": ${clip.framing.note || 'framing set'}`);
      await storage.ensureDir(key);
      const editor = clip.editor;
      const { layout, segments } = renderPlan(project.source, plain(clip.framing), { start: clip.start, end: clip.end, aspectRatio: editor.aspectRatio, focusX: editor.focusX, focusY: editor.focusY, resolution: '480p' });
      cap = await writeCaptions({ project, captions: plain(clip.captions), start: clip.start, end: clip.end, editor, layout, faceLayout: segments?.[0]?.layout, assKey });
      await renderClip({ input: sourcePath, output: storage.resolve(key), start: clip.start, end: clip.end, layout, segments, ...cap, theme: plain(editor.theme), fontsDir: config.fontsDir, fps: project.source.fps, audioEnabled: true, hasAudio: project.source.hasAudio, format: 'mp4', fast: true }, {
        cancelToken,
        onProgress: (p) => setProgress(job, ((done + p) / total) * 100).catch(() => {}),
      });
      clip.preview = { status: 'ready', storageKey: key, renderedAt: new Date() };
    } catch (err) {
      if (err instanceof CancelledError) { clip.preview = { status: 'none' }; await clip.save(); throw err; }
      failed += 1;
      clip.preview = { status: 'failed', error: err.message };
      await log(job, 'warn', `Preview failed for "${clip.title}": ${err.message}`);
    } finally {
      if (cap.assPath) await removeCaptions(assKey);
    }
    await clip.save();
    publishEvent(project.owner, 'clip:update', clip.toPublic());
    done += 1;
    await setProgress(job, (done / total) * 100, { force: true });
  }
  return { rendered: done - failed, failed };
}

function buildExportFileName(project, clip, exp, format) {
  const base = romanizeDevanagari(`${project.title}-${clip.title}`).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'clip';
  return `${base}-${exp._id.toString().slice(-6)}.${format}`;
}

/** Full-quality export honouring the clip's editor settings, layout and caption style. Never adds a watermark. */
export async function runExport(job, cancelToken) {
  const exp = await Export.findById(job.payload?.exportId);
  if (!exp) throw new ProcessingError('Export record missing', { code: 'EXPORT_MISSING' });
  const [project, clip] = await Promise.all([Project.findById(exp.project), Clip.findById(exp.clip)]);
  if (!project?.source?.storageKey || !clip) throw new ProcessingError('Project, source or clip missing', { code: 'NO_SOURCE' });

  exp.status = 'processing';
  exp.startedAt = new Date();
  exp.attempts += 1;
  exp.error = undefined;
  await exp.save();
  publishEvent(exp.owner, 'export:update', exp.toPublic());

  const s = exp.settings || {};
  const editor = { ...plain(clip.editor), ...(s.editor || {}) };
  editor.captionStyle = { ...plain(clip.editor.captionStyle), ...(s.editor?.captionStyle || {}) };
  const { start, end } = validateRange(s.start ?? clip.start, s.end ?? clip.end, project.source.duration, { minDuration: 1, maxDuration: 600 });
  const sourcePath = storage.resolve(project.source.storageKey);
  const format = editor.format === 'webm' ? 'webm' : 'mp4';
  const outKey = keys.exportFile(project._id.toString(), exp._id.toString(), format);
  const assKey = keys.ass(`export-${exp._id.toString()}`);
  let cap = { assPath: null, assBackPath: null };

  try {
    const framing = s.framing || plain(clip.framing) || { layout: 'fill', regions: [], segments: [] };
    const { layout, segments } = renderPlan(project.source, framing, { start, end, aspectRatio: editor.aspectRatio, focusX: editor.focusX, focusY: editor.focusY, resolution: editor.resolution });
    const framingLabel = segments ? `smart framing, ${segments.length} ${segments.length === 1 ? 'shot' : 'shots'}` : `${layout.layout} layout`;
    await setStage(job, 'render', 0, `Rendering "${clip.title}" (${framingLabel}, ${editor.aspectRatio}, ${editor.resolution}, ${format})`);
    cap = await writeCaptions({ project, captions: s.captions || plain(clip.captions), start, end, editor, layout, faceLayout: segments?.[0]?.layout, assKey, displayOverride: s.transcriptDisplay });

    await storage.ensureDir(outKey);
    await renderClip({ input: sourcePath, output: storage.resolve(outKey), start, end, layout, segments, ...cap, theme: plain(editor.theme), fontsDir: config.fontsDir, fps: project.source.fps, audioEnabled: editor.audioEnabled, volume: editor.volume, hasAudio: project.source.hasAudio, format }, {
      cancelToken,
      onProgress: (p) => {
        setProgress(job, p * 100).catch(() => {});
        const pct = Math.round(p * 100);
        if (pct !== exp.progress && pct % 5 === 0) { exp.progress = pct; Export.updateOne({ _id: exp._id }, { $set: { progress: pct } }).catch(() => {}); publishEvent(exp.owner, 'export:update', exp.toPublic()); }
      },
    });
    const stat = await storage.stat(outKey);
    if (!(stat.size > 0)) throw new ProcessingError('Rendered file is empty', { code: 'RENDER_EMPTY' });
    exp.status = 'completed';
    exp.progress = 100;
    exp.storageKey = outKey;
    exp.fileName = buildExportFileName(project, clip, exp, format);
    exp.sizeBytes = stat.size;
    exp.width = layout.width;
    exp.height = layout.height;
    exp.duration = Math.round((end - start) * 1000) / 1000;
    exp.finishedAt = new Date();
    await exp.save();
    publishEvent(exp.owner, 'export:update', exp.toPublic());
    return { exportId: exp._id.toString(), sizeBytes: stat.size, width: layout.width, height: layout.height };
  } catch (err) {
    exp.status = err instanceof CancelledError ? 'cancelled' : 'failed';
    exp.error = err.message?.slice(0, 1000);
    exp.finishedAt = new Date();
    await exp.save();
    publishEvent(exp.owner, 'export:update', exp.toPublic());
    await storage.remove(outKey).catch(() => {});
    throw err;
  } finally {
    if (cap.assPath) await removeCaptions(assKey).catch((e) => logger.warn({ err: e.message }, 'ASS cleanup failed'));
  }
}
