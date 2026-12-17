import multer from 'multer';
import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { storage } from '../lib/storage/index.js';
import { ALLOWED_MIME_PREFIXES, safeExtension, assetExtension } from '../lib/magic.js';
import { badRequest } from '../lib/errors.js';

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, storage.tmpDir()),
  filename: (_req, file, cb) => {
    const ext = safeExtension(file.originalname) || '.bin';
    cb(null, `upload-${crypto.randomUUID()}${ext}`);
  },
});

export const uploadVideo = multer({
  storage: diskStorage,
  limits: { fileSize: config.maxUploadBytes, files: 1, fields: 10 },
  fileFilter: (_req, file, cb) => {
    const ext = safeExtension(file.originalname);
    if (!ext) return cb(badRequest('Unsupported file type. Use mp4, mov, m4v, webm, mkv, avi, mpeg, ts or 3gp.'));
    if (!ALLOWED_MIME_PREFIXES.some((p) => (file.mimetype || '').startsWith(p))) {
      return cb(badRequest(`Unsupported content type ${file.mimetype}`));
    }
    cb(null, true);
  },
}).single('video');

/** Timeline assets: audio (mp3, wav, aac, m4a, ogg, flac) or video files, field name `file`. */
export const uploadAsset = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, storage.tmpDir()),
    filename: (_req, file, cb) => cb(null, `asset-${crypto.randomUUID()}${assetExtension(file.originalname) || '.bin'}`),
  }),
  limits: { fileSize: config.maxUploadBytes, files: 1, fields: 10 },
  fileFilter: (_req, file, cb) => {
    if (!assetExtension(file.originalname)) return cb(badRequest('Unsupported file type. Use mp3, wav, aac, m4a, ogg, flac, a video file (mp4, mov, webm, mkv…) or an image (png, jpg, webp).'));
    cb(null, true);
  },
}).single('file');
