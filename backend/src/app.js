import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import pinoHttp from 'pino-http';
import { config } from './config/env.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { globalLimiter } from './middleware/rateLimit.js';
import api from './routes/index.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' }, contentSecurityPolicy: false }));
  app.use(cors({ origin: config.CORS_ORIGIN.split(',').map((s) => s.trim()), credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use('/api/v1/track', express.text({ type: 'text/plain', limit: '20kb' })); // navigator.sendBeacon sends JSON as text
  if (!config.isTest) {
    app.use(pinoHttp({
      logger,
      genReqId: () => crypto.randomUUID(),
      autoLogging: { ignore: (req) => req.url.startsWith('/api/v1/meta/health') || req.url.startsWith('/api/v1/track') },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }));
  }
  app.use(globalLimiter);

  // API data is never cached by the browser: a cached copy answered with "304 Not Modified" can be stale or
  // unreadable, and the page then fails although the server replied. Media streams keep their own caching.
  app.use('/api/v1', (_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) => { res.set('Cache-Control', 'no-store'); return json(body); };
    next();
  });

  app.use('/api/v1', api);
  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
