import fsp from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { Asset, Composition } from '../models/index.js';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import { validate, objectId } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { importLimiter } from '../middleware/rateLimit.js';
import { uploadAsset } from '../middleware/upload.js';
import { storage, keys } from '../lib/storage/index.js';
import { probeMedia, probeImage, repackForWeb, audioPeaks } from '../lib/ffmpeg.js';
import { assetExtension, mp4NeedsRepack, isImageExtension } from '../lib/magic.js';
import { loadOwnedProject } from '../services/projectService.js';
import { loadOwnedAsset } from '../services/compositionService.js';

/** Timeline assets: music, sound effects and extra video clips, stored per project. */
const router = Router();
router.use(requireAuth);

const listQuery = z.object({ projectId: objectId });
router.get('/', validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const project = await loadOwnedProject(req.user._id, req.query.projectId);
  const assets = await Asset.find({ project: project._id }).sort({ createdAt: -1 });
  res.json({ assets: assets.map((a) => a.toPublic()) });
}));

/** POST /assets (multipart: file=<media>, projectId=<id>). Probed with ffprobe; audio-only files become `audio` assets. */
router.post('/', importLimiter, (req, res, next) => uploadAsset(req, res, (err) => (err ? next(err) : next())), asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file) throw badRequest('No file received (field name must be "file")');
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.body.projectId || '')) throw badRequest('projectId is required');
    const project = await loadOwnedProject(req.user._id, req.body.projectId);
    // a still image (logo, sticker, screenshot) is shown as an overlay for as long as the user likes
    const image = isImageExtension(assetExtension(file.originalname));
    const meta = image ? { ...(await probeImage(file.path)), duration: 0, hasVideo: false, hasAudio: false, container: 'image' } : await probeMedia(file.path);
    if (meta.duration > 3 * 3600) throw badRequest('Assets longer than 3 hours are not supported');
    // overlay videos play in the editor too: repack an MP4 a browser would be slow to open (no re-encode); a failure keeps the upload as it is
    if (meta.hasVideo && ['.mp4', '.m4v'].includes(assetExtension(file.originalname) || '')) {
      try { if (await mp4NeedsRepack(file.path)) await repackForWeb(file.path); } catch { /* keep the uploaded file */ }
    }
    const asset = new Asset({
      owner: req.user._id, project: project._id, kind: image ? 'image' : meta.hasVideo ? 'video' : 'audio',
      name: path.basename(file.originalname || 'asset').slice(0, 200), mimeType: file.mimetype, container: meta.container,
      duration: meta.duration, width: meta.width, height: meta.height, hasAudio: meta.hasAudio, sizeBytes: file.size,
      storageKey: 'pending',
    });
    const key = keys.asset(project._id.toString(), asset._id.toString(), assetExtension(file.originalname) || '.bin');
    await storage.moveIn(file.path, key);
    asset.storageKey = key;
    await asset.save();
    res.status(201).json({ asset: asset.toPublic() });
  } catch (err) {
    await fsp.unlink(file.path).catch(() => {});
    throw err;
  }
}));

router.get('/:id/stream', asyncHandler(async (req, res) => {
  const asset = await loadOwnedAsset(req.user._id, req.params.id);
  if (!(await storage.exists(asset.storageKey))) throw notFound('Asset file is missing');
  const ext = path.extname(asset.storageKey).toLowerCase();
  const types = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aac': 'audio/aac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.flac': 'audio/flac', '.opus': 'audio/ogg', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
  res.sendFile(storage.resolve(asset.storageKey), { acceptRanges: true, cacheControl: false, headers: { 'Content-Type': types[ext] || (asset.kind === 'audio' ? 'audio/mpeg' : 'video/mp4') } });
}));

/** Waveform of an audio / video asset for the timeline bars: `peaks` are 0..1 across the whole file. */
const waves = new Map();
router.get('/:id/waveform', asyncHandler(async (req, res) => {
  const asset = await loadOwnedAsset(req.user._id, req.params.id);
  if (!asset.hasAudio) return res.json({ peaks: [], duration: asset.duration });
  const buckets = Math.max(50, Math.min(2000, Math.round(asset.duration * 20)));
  const key = `${asset._id}:${buckets}`;
  if (!waves.has(key)) {
    if (waves.size > 100) waves.delete(waves.keys().next().value);
    waves.set(key, await audioPeaks(storage.resolve(asset.storageKey), { buckets }));
  }
  res.set('Cache-Control', 'private, max-age=3600').json({ peaks: waves.get(key), duration: asset.duration });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const asset = await loadOwnedAsset(req.user._id, req.params.id);
  const used = await Composition.findOne({ project: asset.project, $or: [{ 'video.asset': asset._id }, { 'video.overlays.asset': asset._id }, { 'video.music.asset': asset._id }, { 'video.sfx.asset': asset._id }, { 'overlays.asset': asset._id }, { 'audio.items.asset': asset._id }] }).select('title');
  if (used) throw conflict(`"${asset.name}" is used in the timeline "${used.title}". Remove it there first.`);
  await storage.remove(asset.storageKey).catch(() => {});
  await asset.deleteOne();
  res.json({ ok: true });
}));

export default router;
