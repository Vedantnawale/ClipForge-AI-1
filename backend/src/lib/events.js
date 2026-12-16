import { createRedis } from '../config/redis.js';
import { logger } from './logger.js';

/**
 * Cross-process event bus. Workers publish progress events to Redis; the API
 * process subscribes and forwards them to Socket.IO rooms (one room per user).
 */
const CHANNEL = 'clipforge:events';

let publisher;
export function publishEvent(userId, event, data) {
  try {
    if (!publisher) publisher = createRedis();
    publisher.publish(CHANNEL, JSON.stringify({ userId: String(userId), event, data, ts: Date.now() })).catch(() => {});
  } catch (err) {
    logger.warn({ err: err.message }, 'publishEvent failed');
  }
}

export function subscribeEvents(handler) {
  const sub = createRedis();
  sub.subscribe(CHANNEL).catch((err) => logger.warn({ err: err.message }, 'Redis subscribe failed'));
  sub.on('message', (_channel, message) => {
    try {
      handler(JSON.parse(message));
    } catch (err) {
      logger.warn({ err: err.message }, 'Bad event payload');
    }
  });
  return sub;
}
