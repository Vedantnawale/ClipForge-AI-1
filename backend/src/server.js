import http from 'node:http';
import { config } from './config/env.js';
import { logger } from './lib/logger.js';
import { connectDb, disconnectDb } from './config/db.js';
import { closeAllRedis, pingRedis } from './config/redis.js';
import { createApp } from './app.js';
import { attachRealtime } from './realtime.js';
import { closeQueues } from './queues/index.js';
import { ffmpegCapabilities } from './lib/ffmpeg.js';
import { aiHealth } from './ai/transcription/client.js';

async function main() {
  await connectDb();
  if (!(await pingRedis())) logger.warn('Redis is not reachable; background jobs will not run until it is');
  const ff = await ffmpegCapabilities();
  if (!ff.available) logger.error({ err: ff.error }, 'FFmpeg not available; uploads and rendering will fail');
  else logger.info({ version: ff.version, formats: ff.formats, subtitles: ff.subtitles }, 'FFmpeg ready');
  const ai = await aiHealth();
  if (!ai.available) logger.warn({ url: config.AI_SERVICE_URL }, 'AI service not reachable yet; transcription jobs will fail until it starts');
  else logger.info({ model: ai.model, loaded: ai.model_loaded }, 'AI service reachable');

  const app = createApp();
  const server = http.createServer(app);
  const realtime = attachRealtime(server);

  let workers;
  if (config.WORKER_EMBEDDED) {
    const { startWorkers } = await import('./queues/workers.js');
    workers = await startWorkers();
  }

  server.listen(config.PORT, config.HOST, () => logger.info({ port: config.PORT, host: config.HOST, env: config.NODE_ENV, embeddedWorker: Boolean(workers) }, 'ClipForge API listening'));

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down');
    server.close();
    await realtime.close().catch(() => {});
    if (workers) await workers.close().catch(() => {});
    await closeQueues().catch(() => {});
    await closeAllRedis().catch(() => {});
    await disconnectDb().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
