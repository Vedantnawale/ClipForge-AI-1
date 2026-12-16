process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'clipforge-worker';
import { logger } from './lib/logger.js';
import { connectDb, disconnectDb } from './config/db.js';
import { closeAllRedis } from './config/redis.js';
import { closeQueues } from './queues/index.js';
import { startWorkers } from './queues/workers.js';

/** Standalone worker process. Run with `npm run worker` when WORKER_EMBEDDED=false. */
async function main() {
  await connectDb();
  const workers = await startWorkers();
  const shutdown = async (signal) => {
    logger.info({ signal }, 'Worker shutting down');
    await workers.close().catch(() => {});
    await closeQueues().catch(() => {});
    await closeAllRedis().catch(() => {});
    await disconnectDb().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Worker failed to start');
  process.exit(1);
});
