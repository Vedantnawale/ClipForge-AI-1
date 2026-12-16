import { Worker, UnrecoverableError } from 'bullmq';
import { config } from '../config/env.js';
import { createRedis } from '../config/redis.js';
import { ProcessingJob } from '../models/index.js';
import { logger } from '../lib/logger.js';
import { ProcessingError, CancelledError } from '../lib/errors.js';
import { QUEUE_NAMES, getQueues } from './index.js';
import { transition, failJob, completeJob, makeCancelToken, recoverStaleJobs, log } from '../services/jobService.js';
import { runImport, onImportFailure } from './processors/importProcessor.js';
import { runAnalyze, onAnalyzeFailure } from './processors/analyzeProcessor.js';
import { runPreview, runExport } from './processors/renderProcessor.js';
import { runCompositionPreview, runCompositionExport } from './processors/compositionProcessor.js';

const HANDLERS = {
  import: { run: runImport, onFailure: onImportFailure },
  analyze: { run: runAnalyze, onFailure: onAnalyzeFailure },
  regenerate: { run: runAnalyze, onFailure: onAnalyzeFailure },
  preview: { run: runPreview },
  export: { run: runExport },
  'composition-preview': { run: runCompositionPreview },
  'composition-export': { run: runCompositionExport },
};

/**
 * Generic BullMQ processor: loads the ProcessingJob, runs the handler with a
 * cancel token, and maps outcomes to truthful terminal states. Retries happen
 * only for errors flagged `permanent: false` and only up to maxAttempts.
 */
async function process(bullJob) {
  const job = await ProcessingJob.findById(bullJob.data.processingJobId);
  if (!job) { logger.warn({ id: bullJob.id }, 'ProcessingJob missing; skipping'); return; }
  if (['completed', 'failed', 'cancelled'].includes(job.status)) return; // terminal: never re-run
  if (job.cancelRequested) { await failJob(job, new CancelledError()); await HANDLERS[job.type]?.onFailure?.(job, new CancelledError()); return; }

  job.attempts += 1;
  await transition(job, 'running', { attempts: job.attempts, maxAttempts: bullJob.opts.attempts || 1 });
  const cancelToken = makeCancelToken(job._id);
  const handler = HANDLERS[job.type];
  if (!handler) { await failJob(job, new ProcessingError(`Unknown job type ${job.type}`)); return; }

  const heartbeat = setInterval(() => ProcessingJob.updateOne({ _id: job._id }, { $set: { heartbeatAt: new Date() } }).catch(() => {}), 10_000);
  try {
    const result = await handler.run(job, cancelToken);
    await completeJob(job, result);
  } catch (err) {
    const retryable = err instanceof ProcessingError && err.permanent === false && job.attempts < (bullJob.opts.attempts || 1);
    if (retryable) {
      await log(job, 'warn', `Attempt ${job.attempts} failed (${err.message}); retrying`);
      await transition(job, 'queued', { stage: 'queued', stageLabel: 'Retrying' });
      throw err; // let BullMQ apply backoff + retry
    }
    await failJob(job, err);
    await handler.onFailure?.(job, err).catch((e) => logger.error({ err: e.message }, 'onFailure hook failed'));
    logger[err instanceof CancelledError ? 'info' : 'warn']({ jobId: job._id.toString(), type: job.type, err: err.message }, 'Job ended');
    throw new UnrecoverableError(err.message); // BullMQ's class: marks the queue job failed with no further attempts
  } finally {
    clearInterval(heartbeat);
  }
}

export async function startWorkers() {
  await recoverStaleJobs(getQueues());
  const mk = (name, concurrency) => {
    const w = new Worker(name, process, { connection: createRedis(), concurrency, lockDuration: 120_000, stalledInterval: 60_000, maxStalledCount: 1 });
    w.on('failed', (bullJob, err) => { if (!(err instanceof UnrecoverableError)) logger.warn({ id: bullJob?.id, err: err.message }, 'BullMQ job failed'); });
    w.on('error', (err) => logger.error({ err: err.message }, 'Worker error'));
    return w;
  };
  const workers = [mk(QUEUE_NAMES.processing, config.PROCESSING_CONCURRENCY), mk(QUEUE_NAMES.render, config.RENDER_CONCURRENCY)];
  logger.info({ processing: config.PROCESSING_CONCURRENCY, render: config.RENDER_CONCURRENCY }, 'Workers started');
  return {
    workers,
    close: async () => { await Promise.all(workers.map((w) => w.close())); },
  };
}
