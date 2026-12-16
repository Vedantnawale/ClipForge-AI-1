import { Queue } from 'bullmq';
import { createRedis } from '../config/redis.js';

export const QUEUE_NAMES = { processing: 'cf-processing', render: 'cf-render' };

let queues;
export function getQueues() {
  if (queues) return queues;
  const connection = createRedis();
  const defaults = { connection, defaultJobOptions: { removeOnComplete: { count: 200 }, removeOnFail: { count: 500 } } };
  queues = {
    processing: new Queue(QUEUE_NAMES.processing, defaults),
    render: new Queue(QUEUE_NAMES.render, defaults),
  };
  return queues;
}

export async function closeQueues() {
  if (!queues) return;
  await Promise.all(Object.values(queues).map((q) => q.close().catch(() => {})));
  queues = undefined;
}

/**
 * Enqueue a BullMQ job for a ProcessingJob document. The BullMQ job id equals
 * the ProcessingJob id, which makes enqueues idempotent (double clicks cannot
 * create duplicate queue entries).
 */
export async function enqueue(queueKey, name, job, { attempts = 1 } = {}) {
  const q = getQueues()[queueKey];
  const bullJob = await q.add(name, { processingJobId: job._id.toString() }, {
    jobId: job._id.toString(),
    attempts,
    backoff: { type: 'exponential', delay: 5000 },
  });
  job.queueName = queueKey;
  job.queueJobId = bullJob.id;
  await job.save();
  return bullJob;
}
