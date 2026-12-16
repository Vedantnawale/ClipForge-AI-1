import { Project, Clip, ProcessingJob, Export } from '../models/index.js';
import { storage, keys } from '../lib/storage/index.js';
import { notFound, conflict } from '../lib/errors.js';
import { assertObjectId } from '../lib/validate.js';
import { createJob, assertNoActiveJob, requestCancel } from './jobService.js';
import { enqueue } from '../queues/index.js';
import { publishEvent } from '../lib/events.js';
import { deleteProjectTimelines } from './compositionService.js';

/** Loads a project and enforces ownership (404 when it isn't the caller's). */
export async function loadOwnedProject(userId, projectId) {
  assertObjectId(projectId, 'project id');
  const project = await Project.findOne({ _id: projectId, owner: userId });
  if (!project) throw notFound('Project not found');
  return project;
}

export async function loadOwnedClip(userId, clipId) {
  assertObjectId(clipId, 'clip id');
  const clip = await Clip.findOne({ _id: clipId, owner: userId });
  if (!clip) throw notFound('Clip not found');
  return clip;
}

export async function deleteProject(project) {
  const active = await ProcessingJob.findOne({ project: project._id, status: { $in: ['queued', 'running'] } });
  if (active) throw conflict('Cancel the running job before deleting this project');
  const id = project._id.toString();
  await Promise.all([
    Clip.deleteMany({ project: project._id }),
    Export.deleteMany({ project: project._id }),
    ProcessingJob.deleteMany({ project: project._id }),
  ]);
  await deleteProjectTimelines(project._id);
  await Promise.all([keys.projectDir(id), keys.previewDir(id), keys.exportDir(id)].map((d) => storage.removeDir(d).catch(() => {})));
  await project.deleteOne();
  publishEvent(project.owner, 'project:deleted', { id });
}

export async function startAnalysis(project, settings, { type = 'analyze' } = {}) {
  if (!project.source?.storageKey) throw conflict('Upload or import a video before analysing');
  await assertNoActiveJob(project._id);
  if (type === 'regenerate' && !project.transcript?.segments?.length) type = 'analyze';
  const job = await createJob({ owner: project.owner, project: project._id, type, payload: { settings }, queueName: 'processing', maxAttempts: 2 });
  project.status = 'processing';
  project.activeJob = job._id;
  project.lastError = undefined;
  if (settings) Object.assign(project.settings, settings);
  await project.save();
  await enqueue('processing', type, job, { attempts: 2 });
  publishEvent(project.owner, 'project:update', project.toSummary());
  return job;
}

export async function startImport(project, url) {
  await assertNoActiveJob(project._id);
  const job = await createJob({ owner: project.owner, project: project._id, type: 'import', payload: { url }, queueName: 'processing', maxAttempts: 2 });
  project.status = 'importing';
  project.activeJob = job._id;
  project.lastError = undefined;
  await project.save();
  await enqueue('processing', 'import', job, { attempts: 2 });
  publishEvent(project.owner, 'project:update', project.toSummary());
  return job;
}

export async function cancelActive(project) {
  const job = await ProcessingJob.findOne({ project: project._id, status: { $in: ['queued', 'running'] } }).sort({ createdAt: -1 });
  if (!job) throw conflict('No active job to cancel');
  await requestCancel(job);
  return job;
}

export async function startPreviewRender(project, clipIds) {
  const job = await createJob({ owner: project.owner, project: project._id, type: 'preview', payload: { clipIds }, queueName: 'render' });
  await Clip.updateMany({ _id: { $in: clipIds } }, { $set: { 'preview.status': 'queued', 'preview.error': null } });
  await enqueue('render', 'preview', job);
  return job;
}
