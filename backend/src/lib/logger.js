import pino from 'pino';

const level = process.env.LOG_LEVEL || 'info';
const isTest = process.env.NODE_ENV === 'test';
const pretty = process.env.NODE_ENV !== 'production' && !isTest && process.stdout.isTTY;

export const logger = pino({
  level: isTest ? 'silent' : level,
  base: { service: process.env.SERVICE_NAME || 'clipforge-api' },
  redact: ['req.headers.cookie', 'req.headers.authorization', 'password'],
  ...(pretty ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } } : {}),
});

export default logger;
