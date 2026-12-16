import { Router } from 'express';
import { z } from 'zod';
import { Project, Export, Composition } from '../models/index.js';
import { asyncHandler, badRequest, notFound } from '../lib/errors.js';
import { validate, editorSettingsSchema, captionSegmentSchema, framingSchema } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { processingLimiter } from '../middleware/rateLimit.js';
import { storage } from '../lib/storage/index.js';
import { validateRange, captionsRelativeTo } from '../lib/time.js';
import { loadOwnedClip, startPreviewRender } from '../services/projectService.js';
import { createExport } from '../services/exportService.js';
import { syncClipComposition, deleteClipTimeline, compositionSummary, isExtended, migrateLegacyTracks, extendedClipComposition, createCompositionExport } from '../services/compositionService.js';
import { ensureFraming } from '../services/framingService.js';
import { buildSrt } from '../lib/captions.js';
import { completeRegions, LAYOUTS } from '../lib/layout.js';
import { resolveDisplay, applyDisplay, clipForDisplay } from '../lib/display.js';
import { publishEvent } from '../lib/events.js';

const router = Router();
router.use(requireAuth);

router.get('/:clipId', asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  const project = await Project.findById(clip.project);
  const comp = await Composition.findOne({ clip: clip._id });
  if (comp) await migrateLegacyTracks(comp);
  res.json({ clip: clipForDisplay(clip, project), project: project ? project.toSummary() : null, composition: comp ? { ...comp.toPublic(), summary: compositionSummary(comp), extended: isExtended(comp) } : null });
}));

const patchSchema = z.object({
  title: z.string().trim().min(1).max(140).optional(),
  start: z.number().min(0).optional(),
  end: z.number().min(0).optional(),
  captions: z.array(captionSegmentSchema).max(500).optional(),
  editor: editorSettingsSchema.partial().optional(),
  framing: framingSchema.partial().optional(),
  rerenderPreview: z.boolean().optional(),
});

/** Persists editor changes. Range/layout edits re-queue the preview render. */
router.patch('/:clipId', validate(patchSchema), asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  const project = await Project.findById(clip.project);
  if (!project?.source) throw notFound('Project source not found');
  const body = req.body;
  const previous = { start: clip.start, end: clip.end };
  let rangeChanged = false;
  let framingChanged = false;
  if (body.start !== undefined || body.end !== undefined) {
    let range;
    try { range = validateRange(body.start ?? clip.start, body.end ?? clip.end, project.source.duration, { minDuration: 1, maxDuration: 600 }); } catch (e) { throw badRequest(e.message); }
    rangeChanged = range.start !== clip.start || range.end !== clip.end;
    clip.start = range.start;
    clip.end = range.end;
  }
  if (body.title) clip.title = body.title;
  if (body.captions) {
    clip.captions = body.captions.filter((c) => c.end > clip.start && c.start < clip.end).sort((a, b) => a.start - b.start);
  }
  if (body.editor) {
    const merged = editorSettingsSchema.safeParse({ ...clip.editor.toObject(), ...body.editor, captionStyle: { ...clip.editor.captionStyle.toObject(), ...(body.editor.captionStyle || {}) } });
    if (!merged.success) throw badRequest(merged.error.issues[0]?.message || 'Invalid editor settings');
    clip.editor = merged.data;
  }
  if (body.framing) {
    const current = clip.framing?.toObject ? clip.framing.toObject() : { layout: 'auto', regions: [], segments: [] };
    const layout = body.framing.layout || current.layout || 'auto';
    const layoutChanged = layout !== current.layout;
    if (body.framing.segments?.length) {
      // Per-shot overrides from the editor, matched to the clip's segments by start/end. Manual shots are never re-detected.
      const segments = (current.segments || []).map((seg) => {
        const o = body.framing.segments.find((x) => Math.abs(x.start - seg.start) < 0.05 && Math.abs(x.end - seg.end) < 0.05);
        if (!o) return seg;
        const l = o.layout || seg.layout;
        const base = o.regions || seg.regions; // a layout change keeps the detected positions as its starting point
        const regions = l === 'fit' ? [] : l === 'fill' ? base.slice(0, 1) : completeRegions(l, base);
        const keepTracks = !o.regions && l === seg.layout;
        return { ...seg, layout: l, regions, tracks: keepTracks ? seg.tracks : [], manual: o.manual !== false, note: o.manual === false ? seg.note : 'Set manually' };
      });
      clip.framing = { ...current, layout, segments };
      framingChanged = true;
    } else if (body.framing.regions) {
      // The user placed the regions for the whole clip: one fixed layout, no per-shot segments, never auto-overwritten.
      const fixed = LAYOUTS.includes(layout) ? layout : 'fill';
      clip.framing = { layout: fixed, regions: fixed === 'fit' ? [] : fixed === 'fill' ? body.framing.regions.slice(0, 1) : completeRegions(fixed, body.framing.regions), segments: [], manual: body.framing.manual !== false, detectedAt: current.detectedAt, facesFound: current.facesFound, note: 'Positioned manually' };
      framingChanged = true;
    } else if (layoutChanged) {
      // New preference without regions: detection runs again in the preview job (manual shots are kept).
      clip.framing = { layout, regions: [], segments: (current.segments || []).filter((x) => x.manual), manual: false, detectedAt: null, facesFound: 0, note: 'Detection pending' };
      framingChanged = true;
    }
  }
  if (rangeChanged && !clip.framing?.manual) {
    // The people may have moved: detect again for the new range (manual shots that still match are kept).
    clip.framing = { ...(clip.framing?.toObject ? clip.framing.toObject() : clip.framing), detectedAt: null, regions: [], note: 'Detection pending' };
  }
  await clip.save();
  if (rangeChanged || framingChanged || body.rerenderPreview) await startPreviewRender(project, [clip._id.toString()]);
  const comp = await syncClipComposition(clip, { previous });
  publishEvent(req.user._id, 'clip:update', clip.toPublic());
  res.json({ clip: clipForDisplay(clip, project), composition: comp ? { ...comp.toPublic(), summary: compositionSummary(comp), extended: isExtended(comp) } : null });
}));

/** Runs people detection again for the clip's current layout (ignores manual positions). */
router.post('/:clipId/detect-faces', processingLimiter, asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  const project = await Project.findById(clip.project);
  if (!project?.source) throw notFound('Project source not found');
  await ensureFraming(project, clip, { force: true });
  await clip.save();
  publishEvent(req.user._id, 'clip:update', clip.toPublic());
  res.json({ clip: clipForDisplay(clip, project) });
}));

router.delete('/:clipId', asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  if (clip.preview?.storageKey) await storage.remove(clip.preview.storageKey).catch(() => {});
  await deleteClipTimeline(clip._id);
  await clip.deleteOne();
  await Project.updateOne({ _id: clip.project }, { $inc: { clipCount: -1 } });
  publishEvent(req.user._id, 'clips:changed', { projectId: clip.project.toString() });
  res.json({ ok: true });
}));

router.get('/:clipId/preview', asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  if (clip.preview?.status !== 'ready' || !clip.preview.storageKey || !(await storage.exists(clip.preview.storageKey))) throw notFound('Preview not rendered yet');
  res.sendFile(storage.resolve(clip.preview.storageKey), { acceptRanges: true, cacheControl: false, headers: { 'Content-Type': 'video/mp4' } });
}));

const srtQuery = z.object({ display: z.enum(['auto', 'original', 'romanized']).optional() });
router.get('/:clipId/captions.srt', validate(srtQuery, 'query'), asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  const project = await Project.findById(clip.project);
  const captions = applyDisplay(captionsRelativeTo(clip.captions, clip.start, clip.end), resolveDisplay(project, req.query.display));
  res.type('text/plain').send(buildSrt(captions));
}));

const exportSchema = z.object({
  start: z.number().min(0).optional(),
  end: z.number().min(0).optional(),
  editor: editorSettingsSchema.partial().optional(),
  captions: z.array(captionSegmentSchema).max(500).optional(),
  framing: framingSchema.optional(),
  transcriptDisplay: z.enum(['auto', 'original', 'romanized']).optional(),
});
router.post('/:clipId/export', processingLimiter, validate(exportSchema), asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  const project = await Project.findById(clip.project);
  if (!project?.source) throw notFound('Project source not found');
  if (req.body.start !== undefined || req.body.end !== undefined) {
    try { validateRange(req.body.start ?? clip.start, req.body.end ?? clip.end, project.source.duration, { minDuration: 1, maxDuration: 600 }); } catch (e) { throw badRequest(e.message); }
  }
  // A clip with overlays / music / sound effects (its own timeline) exports that timeline, with the clip's current settings.
  const comp = Object.keys(req.body || {}).length === 0 ? await extendedClipComposition(clip) : null;
  if (comp) {
    await syncClipComposition(clip);
    const exp = await createCompositionExport(await extendedClipComposition(clip) || comp);
    return res.status(202).json({ export: exp.toPublic() });
  }
  const exp = await createExport(clip, req.body);
  res.status(202).json({ export: exp.toPublic() });
}));

router.get('/:clipId/exports', asyncHandler(async (req, res) => {
  const clip = await loadOwnedClip(req.user._id, req.params.clipId);
  const exports = await Export.find({ clip: clip._id }).sort({ createdAt: -1 }).limit(20);
  res.json({ exports: exports.map((e) => e.toPublic()) });
}));

export default router;
