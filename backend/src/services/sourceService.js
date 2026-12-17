import path from 'node:path';
import fsp from 'node:fs/promises';
import { config } from '../config/env.js';
import { storage, keys } from '../lib/storage/index.js';
import { probe, makeThumbnail, repackForWeb } from '../lib/ffmpeg.js';
import { sniffFile, mp4NeedsRepack } from '../lib/magic.js';
import { ProcessingError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/**
 * Validates a downloaded/uploaded file, probes it, moves it into project
 * storage and updates the project document. Shared by upload and URL import.
 */
export async function attachSourceFile(project, tmpPath, { type, originalName, url, mimeType }) {
  try {
    const container = await sniffFile(tmpPath);
    if (!container) throw new ProcessingError('The file does not look like a supported video (signature check failed)', { code: 'BAD_SIGNATURE' });
    const meta = await probe(tmpPath);
    if (meta.duration > config.MAX_SOURCE_DURATION_SEC) {
      throw new ProcessingError(`Video is ${Math.round(meta.duration / 60)} min long; the limit is ${Math.round(config.MAX_SOURCE_DURATION_SEC / 60)} min`, { code: 'TOO_LONG' });
    }
    if (!meta.hasAudio) {
      throw new ProcessingError('The video has no audio track, so speech cannot be transcribed', { code: 'NO_AUDIO' });
    }
    const ext = path.extname(originalName || url || '').toLowerCase().match(/^\.[a-z0-9]{1,5}$/) ? path.extname(originalName || url || '').toLowerCase() : '.mp4';
    // A fragmented MP4 (or one with its index at the end) makes the editor wait a long time before it can play: repack it, without re-encoding.
    if (container === 'mp4' && ['.mp4', '.m4v'].includes(ext)) {
      try { if (await mp4NeedsRepack(tmpPath)) { await repackForWeb(tmpPath); logger.info({ projectId: project._id.toString() }, 'Source repacked for browser playback'); } } catch (err) { logger.warn({ err: err.message }, 'Source repack failed; keeping the file as uploaded'); }
    }
    const projectId = project._id.toString();

    // Replace any previous source.
    await storage.removeDir(keys.projectDir(projectId)).catch(() => {});
    const key = await storage.moveIn(tmpPath, keys.source(projectId, ext));
    const stat = await storage.stat(key);

    let thumbnailKey;
    try {
      const thumbKey = keys.thumb(projectId);
      await storage.ensureDir(thumbKey);
      await makeThumbnail(storage.resolve(key), storage.resolve(thumbKey), Math.min(3, meta.duration / 2));
      thumbnailKey = thumbKey;
    } catch (err) {
      logger.warn({ err: err.message }, 'Thumbnail generation failed');
    }

    project.source = {
      type, originalName, url, storageKey: key, thumbnailKey, mimeType, container,
      sizeBytes: stat.size, duration: meta.duration, width: meta.width, height: meta.height, fps: meta.fps,
      videoCodec: meta.videoCodec, audioCodec: meta.audioCodec, hasAudio: meta.hasAudio,
    };
    project.status = 'ready';
    project.lastError = undefined;
    project.transcript = undefined;
    project.analysis = undefined;
    project.clipCount = 0;
    await project.save();
    return project;
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}
