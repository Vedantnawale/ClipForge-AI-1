import { LocalStorage } from './localStorage.js';
import { config } from '../../config/env.js';

/**
 * Media storage abstraction. Only a local-disk adapter exists today; an
 * object-storage adapter can implement the same interface later:
 *   resolve(key) -> absolute local path (local only)
 *   ensureDir(key)
 *   moveIn(tmpPath, key) -> key
 *   exists(key), stat(key), remove(key), removeDir(prefix)
 *   createReadStream(key, opts)
 *   tmpPath(ext) -> absolute temp path inside the media dir
 */
export const storage = new LocalStorage(config.mediaDir);

export const keys = {
  source: (projectId, ext) => `sources/${projectId}/source${ext}`,
  projectDir: (projectId) => `sources/${projectId}`,
  thumb: (projectId) => `sources/${projectId}/thumb.jpg`,
  proxy: (projectId) => `sources/${projectId}/proxy.mp4`,
  audio: (projectId) => `tmp/${projectId}-audio.wav`,
  preview: (projectId, clipId) => `previews/${projectId}/${clipId}.mp4`,
  previewDir: (projectId) => `previews/${projectId}`,
  exportFile: (projectId, exportId, format) => `exports/${projectId}/${exportId}.${format}`,
  exportDir: (projectId) => `exports/${projectId}`,
  ass: (id) => `tmp/${id}.ass`,
  asset: (projectId, assetId, ext) => `assets/${projectId}/${assetId}${ext}`,
  assetDir: (projectId) => `assets/${projectId}`,
  compositionPreview: (projectId, compositionId) => `previews/${projectId}/comp-${compositionId}.mp4`,
};
