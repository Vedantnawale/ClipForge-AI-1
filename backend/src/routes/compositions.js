import { Router } from 'express';
import { z } from 'zod';
import { Project, Clip, Asset, Composition, Export } from '../models/index.js';
import { asyncHandler, notFound, conflict } from '../lib/errors.js';
import { validate, compositionSchema, objectId } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { processingLimiter } from '../middleware/rateLimit.js';
import { storage } from '../lib/storage/index.js';
import { loadOwnedProject } from '../services/projectService.js';
import { loadOwnedComposition, createComposition, assertReferences, applyEdit, startCompositionPreview, createCompositionExport, compositionSummary } from '../services/compositionService.js';
import { TRANSITION_TYPES, TRANSITION_INFO, MIN_TRANSITION, MAX_TRANSITION } from '../lib/timeline.js';
import { publishEvent } from '../lib/events.js';

const router = Router();
router.use(requireAuth);

const listQuery = z.object({ projectId: objectId });
/** Project-level timelines only; a clip's own timeline comes with GET /clips/:id. */
router.get('/', validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.query.projectId);
  const items = await Composition.find({ project: project._id, clip: null }).sort({ updatedAt: -1 }).limit(50);
  res.json({ compositions: items.map((c) => ({ ...c.toPublic(), summary: compositionSummary(c) })) });
}));

const createSchema = z.object({ projectId: objectId, title: z.string().trim().min(1).max(140).optional(), clipIds: z.array(objectId).max(50).optional(), clipId: objectId.optional() });
/** With `clipId`: returns (or creates) the timeline that belongs to that clip; otherwise creates a project-level timeline. */
router.post('/', validate(createSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.body.projectId);
  let clip = null;
  if (req.body.clipId) {
    clip = await Clip.findOne({ _id: req.body.clipId, project: project._id });
    if (!clip) throw notFound('Clip not found');
  }
  const existed = clip ? await Composition.exists({ clip: clip._id }) : null;
  const comp = await createComposition(project, { title: req.body.title, clipIds: req.body.clipIds || [], clip });
  res.status(existed ? 200 : 201).json({ composition: comp.toPublic(), summary: compositionSummary(comp) });
}));

/** The composition plus everything the editor needs to draw it: project summary, the project's clips and assets. */
router.get('/:id', asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  const [project, clips, assets] = await Promise.all([
    Project.findById(comp.project),
    Clip.find({ project: comp.project }).sort({ index: 1 }),
    Asset.find({ project: comp.project }).sort({ createdAt: -1 }),
  ]);
  res.json({ composition: comp.toPublic(), summary: compositionSummary(comp), project: project ? project.toSummary() : null, clips: clips.map((c) => c.toPublic()), assets: assets.map((a) => a.toPublic()), transitions: TRANSITION_TYPES.map((id) => ({ id, ...TRANSITION_INFO[id], min: MIN_TRANSITION, max: MAX_TRANSITION })) });
}));

router.patch('/:id', validate(compositionSchema.partial()), asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  const project = await Project.findById(comp.project);
  if (!project) throw notFound('Project not found');
  await assertReferences(project, { ...comp.toObject(), ...req.body });
  applyEdit(comp, req.body);
  await comp.save();
  publishEvent(req.user._id, 'composition:update', comp.toPublic());
  res.json({ composition: comp.toPublic(), summary: compositionSummary(comp) });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  const active = await Export.findOne({ composition: comp._id, status: { $in: ['queued', 'processing'] } }).select('_id');
  if (active) throw conflict('Cancel the running export before deleting this timeline');
  if (comp.preview?.storageKey) await storage.remove(comp.preview.storageKey).catch(() => {});
  await comp.deleteOne();
  res.json({ ok: true });
}));

router.post('/:id/preview', processingLimiter, asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  if (comp.preview?.status === 'ready' && comp.preview.version === comp.version && (await storage.exists(comp.preview.storageKey))) {
    return res.json({ composition: comp.toPublic(), cached: true });
  }
  if (['queued', 'rendering'].includes(comp.preview?.status)) return res.status(202).json({ composition: comp.toPublic(), queued: true });
  await startCompositionPreview(comp);
  res.status(202).json({ composition: comp.toPublic() });
}));

router.get('/:id/preview', asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  if (comp.preview?.status !== 'ready' || !comp.preview.storageKey || !(await storage.exists(comp.preview.storageKey))) throw notFound('Preview not rendered yet');
  res.sendFile(storage.resolve(comp.preview.storageKey), { acceptRanges: true, cacheControl: false, headers: { 'Content-Type': 'video/mp4' } });
}));

router.post('/:id/export', processingLimiter, asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  const exp = await createCompositionExport(comp);
  res.status(202).json({ export: exp.toPublic() });
}));

router.get('/:id/exports', asyncHandler(async (req, res) => {
  const comp = await loadOwnedComposition(req.user._id, req.params.id);
  const exports = await Export.find({ composition: comp._id }).sort({ createdAt: -1 }).limit(20);
  res.json({ exports: exports.map((e) => e.toPublic()) });
}));

export default router;
