import { Router } from 'express';
import { z } from 'zod';
import { Export, ProcessingJob } from '../models/index.js';
import { asyncHandler, notFound, conflict } from '../lib/errors.js';
import { validate, assertObjectId } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { storage } from '../lib/storage/index.js';
import { retryExport } from '../services/exportService.js';
import { requestCancel } from '../services/jobService.js';
import { publishEvent } from '../lib/events.js';

const router = Router();
router.use(requireAuth);

async function loadOwnedExport(userId, id) {
  assertObjectId(id, 'export id');
  const exp = await Export.findOne({ _id: id, owner: userId });
  if (!exp) throw notFound('Export not found');
  return exp;
}

const listSchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25), status: z.string().optional() });
router.get('/', validate(listSchema, 'query'), asyncHandler(async (req, res) => {
  const { page, limit, status } = req.query;
  const filter = { owner: req.user._id };
  if (status) filter.status = status;
  const [items, total] = await Promise.all([
    Export.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    Export.countDocuments(filter),
  ]);
  res.json({ exports: items.map((e) => e.toPublic()), page, limit, total });
}));

router.get('/:exportId/status', asyncHandler(async (req, res) => {
  const exp = await loadOwnedExport(req.user._id, req.params.exportId);
  const job = exp.job ? await ProcessingJob.findById(exp.job) : null;
  res.json({ export: exp.toPublic(), job: job ? job.toPublic() : null });
}));

router.get('/:exportId/download', asyncHandler(async (req, res) => {
  const exp = await loadOwnedExport(req.user._id, req.params.exportId);
  if (exp.status !== 'completed' || !exp.storageKey) throw conflict('Export is not completed');
  if (!(await storage.exists(exp.storageKey))) throw notFound('The exported file is missing from storage. Re-export the clip.');
  res.download(storage.resolve(exp.storageKey), exp.fileName || `clip.${exp.settings?.editor?.format || 'mp4'}`);
}));

router.post('/:exportId/retry', asyncHandler(async (req, res) => {
  const exp = await loadOwnedExport(req.user._id, req.params.exportId);
  const next = await retryExport(exp);
  res.status(202).json({ export: next.toPublic() });
}));

router.post('/:exportId/cancel', asyncHandler(async (req, res) => {
  const exp = await loadOwnedExport(req.user._id, req.params.exportId);
  if (!['queued', 'processing'].includes(exp.status)) throw conflict('Export is not running');
  const job = exp.job ? await ProcessingJob.findById(exp.job) : null;
  if (job) await requestCancel(job);
  if (exp.status === 'queued') { exp.status = 'cancelled'; exp.finishedAt = new Date(); await exp.save(); publishEvent(req.user._id, 'export:update', exp.toPublic()); }
  res.json({ export: exp.toPublic() });
}));

router.delete('/:exportId', asyncHandler(async (req, res) => {
  const exp = await loadOwnedExport(req.user._id, req.params.exportId);
  if (['queued', 'processing'].includes(exp.status)) throw conflict('Cancel the export before deleting it');
  if (exp.storageKey) await storage.remove(exp.storageKey).catch(() => {});
  await exp.deleteOne();
  res.json({ ok: true });
}));

export default router;
