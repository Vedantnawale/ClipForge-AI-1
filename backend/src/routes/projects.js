import { Router } from 'express';
import { z } from 'zod';
import { Project, Clip, ProcessingJob, Export } from '../models/index.js';
import { asyncHandler, notFound, badRequest, conflict } from '../lib/errors.js';
import { validate, processingSettingsSchema, processingSettingsPatch, editorSettingsSchema, captionSegmentSchema, LAYOUT_CHOICES } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { processingLimiter } from '../middleware/rateLimit.js';
import { storage } from '../lib/storage/index.js';
import { romanizeSegments } from '../lib/romanize.js';
import { resolveDisplay, clipForDisplay } from '../lib/display.js';
import { validateRange } from '../lib/time.js';
import { loadOwnedProject, deleteProject, startAnalysis, cancelActive, startPreviewRender } from '../services/projectService.js';
import { createBatchExport } from '../services/exportService.js';
import { publishEvent } from '../lib/events.js';
import { ensureProxy } from '../services/proxyService.js';

const router = Router();
router.use(requireAuth);

const createSchema = z.object({
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().max(2000).optional().default(''),
  settings: processingSettingsPatch.optional(),
});
const updateSchema = z.object({
  title: z.string().trim().min(1).max(140).optional(),
  description: z.string().trim().max(2000).optional(),
  settings: processingSettingsPatch.optional(),
});
const analyzeSchema = z.object({ settings: processingSettingsPatch.optional() });
const listSchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(50).default(12), status: z.string().optional(), q: z.string().max(100).optional() });

function mergeSettings(project, patch) {
  const merged = { ...project.settings.toObject(), ...(patch || {}) };
  const parsed = processingSettingsSchema.safeParse(merged);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message || 'Invalid settings');
  return parsed.data;
}

router.post('/', validate(createSchema), asyncHandler(async (req, res) => {
  const prefs = req.user.preferences || {};
  const settings = { languageMode: prefs.languageMode, aspectRatio: prefs.aspectRatio, clipCount: prefs.clipCount, targetDuration: prefs.targetDuration, transcriptDisplay: prefs.transcriptDisplay, ...(req.body.settings || {}) };
  const parsed = processingSettingsSchema.safeParse(settings);
  const project = await Project.create({ owner: req.user._id, title: req.body.title, description: req.body.description, settings: parsed.success ? parsed.data : undefined });
  res.status(201).json({ project: project.toSummary() });
}));

router.get('/', validate(listSchema, 'query'), asyncHandler(async (req, res) => {
  const { page, limit, status, q } = req.query;
  const filter = { owner: req.user._id };
  if (status) filter.status = status;
  if (q) filter.title = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const [items, total] = await Promise.all([
    Project.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit),
    Project.countDocuments(filter),
  ]);
  res.json({ projects: items.map((p) => p.toSummary()), page, limit, total });
}));

router.get('/:projectId', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const [activeJob, lastJob, clipCount] = await Promise.all([
    ProcessingJob.findOne({ project: project._id, status: { $in: ['queued', 'running'] } }).sort({ createdAt: -1 }),
    ProcessingJob.findOne({ project: project._id, type: { $in: ['analyze', 'regenerate', 'import'] } }).sort({ createdAt: -1 }),
    Clip.countDocuments({ project: project._id }),
  ]);
  if (clipCount !== project.clipCount) { project.clipCount = clipCount; await project.save(); }
  res.json({ project: project.toSummary(), activeJob: activeJob ? activeJob.toPublic() : null, lastJob: lastJob ? lastJob.toPublic() : null });
}));

router.patch('/:projectId', validate(updateSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (req.body.title !== undefined) project.title = req.body.title;
  if (req.body.description !== undefined) project.description = req.body.description;
  if (req.body.settings) project.settings = mergeSettings(project, req.body.settings);
  await project.save();
  publishEvent(req.user._id, 'project:update', project.toSummary());
  res.json({ project: project.toSummary() });
}));

router.delete('/:projectId', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  await deleteProject(project);
  res.json({ ok: true });
}));

// ---- Processing -----------------------------------------------------------

router.post('/:projectId/analyze', processingLimiter, validate(analyzeSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const settings = mergeSettings(project, req.body.settings);
  const job = await startAnalysis(project, settings, { type: 'analyze' });
  res.status(202).json({ job: job.toPublic(), project: project.toSummary() });
}));

router.post('/:projectId/regenerate-clips', processingLimiter, validate(analyzeSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const settings = mergeSettings(project, req.body.settings);
  const job = await startAnalysis(project, settings, { type: 'regenerate' });
  res.status(202).json({ job: job.toPublic(), project: project.toSummary() });
}));

router.post('/:projectId/cancel', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const job = await cancelActive(project);
  res.json({ job: job.toPublic() });
}));

router.get('/:projectId/progress', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const jobs = await ProcessingJob.find({ project: project._id }).sort({ createdAt: -1 }).limit(10);
  const active = jobs.find((j) => ['queued', 'running'].includes(j.status));
  res.json({ status: project.status, activeJob: active ? active.toPublic() : null, jobs: jobs.map((j) => j.toPublic()) });
}));

// ---- Transcript -----------------------------------------------------------

const transcriptQuery = z.object({ display: z.enum(['auto', 'original', 'romanized']).optional() });
router.get('/:projectId/transcript', validate(transcriptQuery, 'query'), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (!project.transcript?.segments?.length) return res.json({ transcript: null });
  const t = project.transcript;
  const display = resolveDisplay(project, req.query.display);
  const segments = t.segments.map((s) => ({ start: s.start, end: s.end, text: s.text, language: s.language, confidence: s.confidence, ...(s.words?.length ? { words: s.words.map((w) => ({ start: w.start, end: w.end, text: w.text })) } : {}) }));
  res.json({
    transcript: {
      language: t.language, languageProbability: t.languageProbability, languageMode: t.languageMode, engine: t.engine, model: t.model,
      wordCount: t.wordCount, editedAt: t.editedAt, createdAt: t.createdAt, display, hasWordTimings: t.segments.some((s) => s.words?.length),
      segments: display === 'romanized' ? romanizeSegments(segments) : segments,
    },
  });
}));

const transcriptPatch = z.object({ segments: z.array(captionSegmentSchema).min(1).max(5000) });
router.put('/:projectId/transcript', validate(transcriptPatch), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (!project.transcript) throw conflict('No transcript yet');
  const duration = project.source?.duration || Infinity;
  // Keep word timings for segments whose text did not change (same window, same text).
  const previous = new Map(project.transcript.segments.map((s) => [`${s.start}|${s.end}|${s.text}`, s.words]));
  const segments = req.body.segments
    .filter((s) => s.start < duration)
    .map((s) => {
      const kept = s.words?.length ? s.words : previous.get(`${s.start}|${s.end}|${s.text}`);
      return { start: s.start, end: Math.min(s.end, duration), text: s.text, ...(kept?.length ? { words: kept } : {}) };
    })
    .sort((a, b) => a.start - b.start);
  project.transcript.segments = segments;
  project.transcript.wordCount = segments.reduce((a, s) => a + s.text.split(/\s+/).length, 0);
  project.transcript.editedAt = new Date();
  await project.save();
  res.json({ ok: true, segments: segments.length });
}));

// ---- Media ---------------------------------------------------------------

router.get('/:projectId/source', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (!project.source?.storageKey || !(await storage.exists(project.source.storageKey))) throw notFound('Source video not available');
  const container = project.source.container || '';
  const type = /webm/.test(container) ? 'video/webm' : /matroska/.test(container) ? 'video/x-matroska' : 'video/mp4';
  res.sendFile(storage.resolve(project.source.storageKey), { acceptRanges: true, cacheControl: false, headers: { 'Content-Type': type } });
}));

/** Asks for the light editing copy of the source (made once, in the background). Answers with its status; `retry` starts a failed one again. */
router.post('/:projectId/proxy', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (!project.source?.storageKey) throw notFound('Source video not available');
  const status = await ensureProxy(project, { retry: Boolean(req.body?.retry) });
  res.json({ status });
}));

router.get('/:projectId/proxy', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const s = project.source;
  if (s?.proxyStatus !== 'ready' || !s.proxyKey || !(await storage.exists(s.proxyKey))) throw notFound('The editing copy is not ready');
  res.sendFile(storage.resolve(s.proxyKey), { acceptRanges: true, cacheControl: false, headers: { 'Content-Type': 'video/mp4' } });
}));

router.get('/:projectId/thumbnail', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (!project.source?.thumbnailKey || !(await storage.exists(project.source.thumbnailKey))) throw notFound('No thumbnail');
  res.sendFile(storage.resolve(project.source.thumbnailKey), { maxAge: '1h' });
}));

// ---- Clips under a project ------------------------------------------------

router.get('/:projectId/clips', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const clips = await Clip.find({ project: project._id }).sort({ index: 1, start: 1 });
  res.json({ clips: clips.map((c) => clipForDisplay(c, project)), display: resolveDisplay(project) });
}));

const manualClipSchema = z.object({
  title: z.string().trim().min(1).max(140).optional(),
  start: z.number().min(0),
  end: z.number().min(0),
  editor: editorSettingsSchema.partial().optional(),
  layout: z.enum(LAYOUT_CHOICES).optional(),
});
router.post('/:projectId/clips', validate(manualClipSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  if (!project.source) throw conflict('Project has no source video');
  let range;
  try { range = validateRange(req.body.start, req.body.end, project.source.duration, { minDuration: 1, maxDuration: 600 }); } catch (e) { throw badRequest(e.message); }
  const captions = (project.transcript?.segments || []).filter((s) => s.end > range.start && s.start < range.end).map((s) => ({ start: s.start, end: s.end, text: s.text, ...(s.words?.length ? { words: s.words.map((w) => ({ start: w.start, end: w.end, text: w.text })) } : {}) }));
  const index = await Clip.countDocuments({ project: project._id });
  const clip = await Clip.create({
    project: project._id, owner: req.user._id, index, title: req.body.title || `Manual clip ${index + 1}`, start: range.start, end: range.end,
    score: 0, reason: 'Created manually', excerpt: captions.map((c) => c.text).join(' ').slice(0, 600), captions, origin: 'manual',
    editor: { aspectRatio: project.settings.aspectRatio, captionsEnabled: project.settings.captionsEnabled, ...(req.body.editor || {}) },
    framing: { layout: req.body.layout || project.settings.layout || 'auto', regions: [], segments: [] },
    preview: { status: 'queued' },
  });
  project.clipCount = index + 1;
  await project.save();
  await startPreviewRender(project, [clip._id.toString()]);
  res.status(201).json({ clip: clipForDisplay(clip, project) });
}));

const batchSchema = z.object({ clipIds: z.array(z.string()).min(1).max(50).optional(), editor: editorSettingsSchema.partial().optional() });
router.post('/:projectId/export', processingLimiter, validate(batchSchema), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const filter = { project: project._id };
  if (req.body.clipIds) filter._id = { $in: req.body.clipIds };
  const clips = await Clip.find(filter).sort({ index: 1 });
  if (!clips.length) throw notFound('No clips to export');
  const result = await createBatchExport(clips, { editor: req.body.editor });
  res.status(202).json({ batchId: result.batchId, exports: result.exports.map((e) => e.toPublic()), skipped: result.skipped });
}));

router.get('/:projectId/exports', asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.params.projectId);
  const exports = await Export.find({ project: project._id }).sort({ createdAt: -1 }).limit(100);
  res.json({ exports: exports.map((e) => e.toPublic()) });
}));

export default router;
