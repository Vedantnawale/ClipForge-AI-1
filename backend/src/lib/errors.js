import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { logger } from './logger.js';

export class AppError extends Error {
  constructor(status, message, { code = 'ERROR', details = undefined, expose = true } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = expose;
  }
}

export const badRequest = (msg, details) => new AppError(400, msg, { code: 'BAD_REQUEST', details });
export const unauthorized = (msg = 'Authentication required') => new AppError(401, msg, { code: 'UNAUTHORIZED' });
export const forbidden = (msg = 'You do not have access to this resource') => new AppError(403, msg, { code: 'FORBIDDEN' });
export const notFound = (msg = 'Not found') => new AppError(404, msg, { code: 'NOT_FOUND' });
export const conflict = (msg, details) => new AppError(409, msg, { code: 'CONFLICT', details });
export const unprocessable = (msg, details) => new AppError(422, msg, { code: 'UNPROCESSABLE', details });

/** Error raised by processing stages. `permanent` disables retries. */
export class ProcessingError extends Error {
  constructor(message, { code = 'PROCESSING_FAILED', permanent = true, details = undefined } = {}) {
    super(message);
    this.code = code;
    this.permanent = permanent;
    this.details = details;
  }
}

export class CancelledError extends ProcessingError {
  constructor(message = 'Cancelled by user') {
    super(message, { code: 'CANCELLED', permanent: true });
  }
}

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.originalUrl} not found` } });
}

export function errorHandler(err, req, res, _next) {
  let status = 500;
  let body = { code: 'INTERNAL', message: 'Something went wrong' };

  if (err instanceof AppError) {
    status = err.status;
    body = { code: err.code, message: err.expose ? err.message : 'Request failed', details: err.details };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      code: 'VALIDATION',
      message: 'Invalid request',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    body = { code: 'VALIDATION', message: err.message };
  } else if (err instanceof mongoose.Error.CastError) {
    status = 400;
    body = { code: 'BAD_ID', message: `Invalid ${err.path}` };
  } else if (err?.code === 11000) {
    status = 409;
    body = { code: 'DUPLICATE', message: 'A record with that value already exists' };
  } else if (err?.name === 'MulterError') {
    status = 400;
    body = { code: 'UPLOAD', message: err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than the allowed upload size' : err.message };
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    body = { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' };
  } else if (err?.status && err?.expose) {
    status = err.status;
    body = { code: 'HTTP', message: err.message };
  }

  if (status >= 500) logger.error({ err, reqId: req.id }, 'Unhandled error');
  else logger.debug({ err: err.message, status }, 'Request error');

  res.status(status).json({ error: body });
}
