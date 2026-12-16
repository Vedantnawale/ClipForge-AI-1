import IORedis from 'ioredis';
import { config } from './env.js';
import { logger } from '../lib/logger.js';

const connections = new Set();

export function createRedis(opts = {}) {
  const conn = new IORedis(config.REDIS_URL, {
    maxRetriesPerRequest: null, // required by BullMQ
    enableReadyCheck: false,
    lazyConnect: false,
    ...opts,
  });
  conn.on('error', (err) => logger.warn({ err: err.message }, 'Redis connection error'));
  connections.add(conn);
  return conn;
}

let shared;
export function getRedis() {
  if (!shared) shared = createRedis();
  return shared;
}

export async function pingRedis() {
  try {
    const r = getRedis();
    const res = await r.ping();
    return res === 'PONG';
  } catch {
    return false;
  }
}

export async function closeAllRedis() {
  await Promise.all([...connections].map((c) => c.quit().catch(() => c.disconnect())));
  connections.clear();
  shared = undefined;
}
