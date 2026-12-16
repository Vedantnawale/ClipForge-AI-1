import { Router } from 'express';
import { z } from 'zod';
import { ProcessingJob } from '../models/index.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { validate, assertObjectId } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { requestCancel } from '../services/jobService.js';

const router = Router();
router.use(requireAuth);

const listSchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(10), status: z.string().optional(), project: z.string().optional() });
router.get('/', validate(listSchema, 'query'), asyncHandler(async (req, res) => {
  const filter = { owner: req.user._id };
  if (req.query.status) filter.status = req.query.status;
  if (req.query.project) filter.project = assertObjectId(req.query.project, 'project id');
  const jobs = await ProcessingJob.find(filter).sort({ createdAt: -1 }).limit(req.query.limit).populate('project', 'title');
  res.json({ jobs: jobs.map((j) => ({ ...j.toPublic(), projectTitle: j.project?.title || null, project: j.project?._id?.toString() || null })) });
}));

router.get('/:jobId', asyncHandler(async (req, res) => {
  assertObjectId(req.params.jobId, 'job id');
  const job = await ProcessingJob.findOne({ _id: req.params.jobId, owner: req.user._id });
  if (!job) throw notFound('Job not found');
  res.json({ job: job.toPublic() });
}));

router.post('/:jobId/cancel', asyncHandler(async (req, res) => {
  assertObjectId(req.params.jobId, 'job id');
  const job = await ProcessingJob.findOne({ _id: req.params.jobId, owner: req.user._id });
  if (!job) throw notFound('Job not found');
  await requestCancel(job);
  res.json({ job: job.toPublic() });
}));

export default router;
