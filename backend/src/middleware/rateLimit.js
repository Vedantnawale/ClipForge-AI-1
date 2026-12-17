import rateLimit from 'express-rate-limit';
import { config } from '../config/env.js';

const make = (windowMs, limit, message, extra = {}) =>
  rateLimit({
    windowMs,
    limit: config.isTest ? 10_000 : limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message } },
    ...extra,
  });

/** Media streams (source video, previews, downloads) are served with HTTP range requests: a <video> element can make hundreds per minute while seeking, so they are not counted. */
const isMediaStream = (req) => req.method === 'GET' && /\/(source|preview|download|stream)$/.test(req.path);

export const globalLimiter = make(60 * 1000, 600, 'Too many requests, slow down', { skip: isMediaStream });
export const trackLimiter = make(60 * 1000, 120, 'Too many tracking requests');
export const authLimiter = make(15 * 60 * 1000, 30, 'Too many authentication attempts. Try again in 15 minutes.');
export const importLimiter = make(15 * 60 * 1000, 40, 'Too many upload/import requests. Try again later.');
export const processingLimiter = make(15 * 60 * 1000, 60, 'Too many processing requests. Try again later.');
