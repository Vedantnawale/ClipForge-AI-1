import { Router } from 'express';
import fsp from 'node:fs/promises';
import { z } from 'zod';
import { asyncHandler, badRequest, conflict, AppError } from '../lib/errors.js';
import { validate } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { importLimiter } from '../middleware/rateLimit.js';
import { uploadVideo } from '../middleware/upload.js';
import { parsePublicUrl } from '../lib/ssrf.js';
import { loadOwnedProject, startImport } from '../services/projectService.js';
import { attachSourceFile } from '../services/sourceService.js';
import { assertNoActiveJob } from '../services/jobService.js';
import { Clip, ProcessingJob } from '../models/index.js';
import { publishEvent } from '../lib/events.js';

const router = Router();
router.use(requireAuth);

/**
 * POST /videos/upload  (multipart: video=<file>, projectId=<id>)
 * Validates extension/MIME (multer), file signature, probes with ffprobe and
 * attaches the file to the project.
 */
router.post('/upload', importLimiter, (req, res, next) => uploadVideo(req, res, (err) => (err ? next(err) : next())), asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file) throw badRequest('No video file received (field name must be "video")');
  try {
    const project = await loadOwnedProject(req.user._id, req.body.projectId);
    await assertNoActiveJob(project._id);
    await Clip.deleteMany({ project: project._id });
    try {
      await attachSourceFile(project, file.path, { type: 'upload', originalName: file.originalname, mimeType: file.mimetype });
    } catch (err) {
      throw new AppError(422, err.message, { code: err.code || 'INVALID_VIDEO' });
    }
    publishEvent(req.user._id, 'project:update', project.toSummary());
    res.status(201).json({ project: project.toSummary() });
  } catch (err) {
    await fsp.unlink(file.path).catch(() => {});
    throw err;
  }
}));

const importSchema = z.object({ projectId: z.string(), url: z.string().min(8).max(2048) });
router.post('/import-url', importLimiter, validate(importSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.body.projectId);
  let url;
  try { url = parsePublicUrl(req.body.url); } catch (e) { throw badRequest(e.message); }
  const host = url.hostname.toLowerCase();
  if (/(^|\.)(youtube\.com|youtu\.be|instagram\.com|tiktok\.com|facebook\.com|fb\.watch|x\.com|twitter\.com|vimeo\.com|twitch\.tv)$/.test(host)) {
    throw conflict('Platform links are not supported: ClipForge only imports direct links to video files you are authorized to access. Download the file and upload it instead.');
  }
  const job = await startImport(project, url.toString());
  res.status(202).json({ job: job.toPublic(), project: project.toSummary() });
}));

/** Source status for a project (videoId == projectId). */
router.get('/:projectId/status', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const job = await ProcessingJob.findOne({ project: project._id, type: 'import' }).sort({ createdAt: -1 });
  res.json({ status: project.status, source: project.toSummary().source, importJob: job ? job.toPublic() : null, lastError: project.lastError || null });
}));

export default router;
