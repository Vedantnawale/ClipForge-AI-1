import { ProcessingJob, Project, canTransition, TERMINAL_STATUSES } from '../models/index.js';
import { publishEvent } from '../lib/events.js';
import { logger } from '../lib/logger.js';
import { conflict } from '../lib/errors.js';

const MAX_LOGS = 200;

/**
 * Mongoose refuses parallel save() calls on one document. Progress callbacks
 * fire from ffmpeg/AI polling at any time, so every write to a job document is
 * chained through a per-job promise queue.
 */
const chains = new Map();
function serialize(job, fn) {
  const key = job._id.toString();
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(key, next);
  next.finally(() => { if (chains.get(key) === next) chains.delete(key); }).catch(() => {});
  return next;
}

export const STAGE_LABELS = {
  queued: 'Queued',
  download: 'Downloading source',
  probe: 'Reading video metadata',
  extract_audio: 'Extracting audio',
  transcribe: 'Transcribing speech',
  silence: 'Detecting pauses',
  analyze: 'Selecting highlights',
  framing: 'Finding people for the layout',
  preview: 'Rendering previews',
  render: 'Rendering export',
  cleanup: 'Cleaning up',
  done: 'Completed',
};

function emit(job, extra = {}) {
  publishEvent(job.owner, 'job:update', { ...job.toPublic(), logs: job.logs.slice(-5), ...extra });
}

export async function createJob({ owner, project, type, payload, maxAttempts = 1, queueName }) {
  const job = await ProcessingJob.create({ owner, project, type, payload, maxAttempts, queueName, stage: 'queued', stageLabel: 'Queued' });
  emit(job);
  return job;
}

/** Throws 409 if the project already has a non-terminal job. */
export async function assertNoActiveJob(projectId) {
  const active = await ProcessingJob.findOne({ project: projectId, status: { $in: ['queued', 'running'] } }).select('_id type status');
  if (active) throw conflict(`This project already has a ${active.type} job in progress`, { jobId: active._id.toString() });
}

export function transition(job, status, patch = {}) {
  return serialize(job, async () => {
    if (!canTransition(job.status, status)) {
      logger.warn({ jobId: job._id.toString(), from: job.status, to: status }, 'Illegal job transition ignored');
      return job;
    }
    job.status = status;
    if (status === 'running' && !job.startedAt) job.startedAt = new Date();
    if (TERMINAL_STATUSES.includes(status)) job.finishedAt = new Date();
    Object.assign(job, patch);
    job.heartbeatAt = new Date();
    await job.save();
    emit(job);
    return job;
  });
}

export function setStage(job, stage, progress = 0, message) {
  return serialize(job, async () => {
    job.stage = stage;
    job.stageLabel = STAGE_LABELS[stage] || stage;
    job.progress = Math.max(0, Math.min(100, Math.round(progress)));
    job.heartbeatAt = new Date();
    if (message) pushLog(job, 'info', message);
    await job.save();
    emit(job);
  });
}

let lastProgressSave = new Map();
/** Throttled progress update (saves at most every ~1.5s per job). */
export async function setProgress(job, progress, { force = false } = {}) {
  const p = Math.max(0, Math.min(100, Math.round(progress)));
  const now = Date.now();
  const last = lastProgressSave.get(job._id.toString()) || 0;
  if (!force && p === job.progress) return;
  if (!force && now - last < 1500) return;
  lastProgressSave.set(job._id.toString(), now);
  job.progress = p;
  job.heartbeatAt = new Date();
  await ProcessingJob.updateOne({ _id: job._id }, { $set: { progress: p, heartbeatAt: job.heartbeatAt } });
  emit(job);
}

export function pushLog(job, level, message) {
  job.logs.push({ ts: new Date(), level, message: String(message).slice(0, 1000) });
  if (job.logs.length > MAX_LOGS) job.logs = job.logs.slice(-MAX_LOGS);
}

export function log(job, level, message) {
  return serialize(job, async () => {
    pushLog(job, level, message);
    job.heartbeatAt = new Date();
    await job.save();
    emit(job);
  });
}

export async function failJob(job, err) {
  const message = err?.message || 'Unknown error';
  const code = err?.code || 'PROCESSING_FAILED';
  pushLog(job, 'error', message);
  await transition(job, err?.code === 'CANCELLED' ? 'cancelled' : 'failed', {
    error: { message: message.slice(0, 1000), code, details: typeof err?.details === 'string' ? err.details.slice(0, 4000) : undefined },
  });
}

export async function completeJob(job, result) {
  job.stage = 'done';
  job.stageLabel = STAGE_LABELS.done;
  job.progress = 100;
  await transition(job, 'completed', { result });
}

export function makeCancelToken(jobId) {
  let cached = false;
  let lastCheck = 0;
  return {
    async isCancelled() {
      if (cached) return true;
      const now = Date.now();
      if (now - lastCheck < 1000) return cached;
      lastCheck = now;
      const doc = await ProcessingJob.findById(jobId).select('cancelRequested status').lean();
      cached = Boolean(doc?.cancelRequested) || doc?.status === 'cancelled';
      return cached;
    },
  };
}

export async function requestCancel(job) {
  if (TERMINAL_STATUSES.includes(job.status)) throw conflict('Job already finished');
  // Atomic update: the worker process may be saving its own copy of this doc.
  await ProcessingJob.updateOne({ _id: job._id }, { $set: { cancelRequested: true, heartbeatAt: new Date() }, $push: { logs: { ts: new Date(), level: 'warn', message: 'Cancellation requested' } } });
  job.cancelRequested = true;
  pushLog(job, 'warn', 'Cancellation requested');
  emit(job);
  return job;
}

export async function setProjectStatus(projectId, status, patch = {}) {
  const project = await Project.findByIdAndUpdate(projectId, { $set: { status, ...patch } }, { new: true });
  if (project) publishEvent(project.owner, 'project:update', project.toSummary());
  return project;
}

/**
 * Called on worker startup: any job still marked queued/running whose queue
 * entry no longer exists (process died) is marked failed so it never hangs.
 */
export async function recoverStaleJobs(queues) {
  const stale = await ProcessingJob.find({ status: { $in: ['queued', 'running'] } });
  let fixed = 0;
  for (const job of stale) {
    const queue = queues[job.queueName];
    let alive = false;
    if (queue && job.queueJobId) {
      const qj = await queue.getJob(job.queueJobId).catch(() => null);
      if (qj) {
        const state = await qj.getState().catch(() => 'unknown');
        alive = ['waiting', 'delayed', 'prioritized', 'waiting-children'].includes(state);
      }
    }
    if (alive) continue;
    pushLog(job, 'error', 'Interrupted: the worker restarted before this job finished. Please retry.');
    job.status = 'failed';
    job.finishedAt = new Date();
    job.error = { message: 'Interrupted by a worker restart. Please retry.', code: 'INTERRUPTED' };
    await job.save();
    if (['analyze', 'regenerate', 'import'].includes(job.type)) {
      const project = await Project.findById(job.project);
      if (project && ['processing', 'importing'].includes(project.status)) {
        project.status = project.source ? 'ready' : 'draft';
        project.lastError = 'Processing was interrupted by a restart. Please retry.';
        project.activeJob = undefined;
        await project.save();
      }
    }
    fixed += 1;
  }
  if (fixed) logger.warn({ fixed }, 'Marked stale jobs as failed');
  return fixed;
}
