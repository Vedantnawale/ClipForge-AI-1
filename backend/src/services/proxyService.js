import fsp from 'node:fs/promises';
import { config } from '../config/env.js';
import { Project } from '../models/index.js';
import { storage, keys } from '../lib/storage/index.js';
import { runProcess, buildProxyArgs, probeMedia } from '../lib/ffmpeg.js';
import { publishEvent } from '../lib/events.js';
import { logger } from '../lib/logger.js';

/**
 * Editing proxy: a light 720p / 30 fps copy of a project's source video that
 * the clip editor plays instead of the original, so a big 1080p or 60 fps
 * file opens and seeks quickly. It has the same timestamps and aspect ratio,
 * so every crop and time in the editor stays the same; exports always read
 * the original file.
 *
 * The copy is made by one FFmpeg run inside this process (not a queue job, so
 * it never blocks an export or an analysis). `running` remembers the projects
 * being encoded; a project left at "rendering" by a restart is simply started
 * again the next time the editor asks.
 */
const running = new Set();

/** True when the original is heavier than the proxy would be (taller than 720p or faster than about 30 fps). */
export const needsProxy = (source) => Boolean(source?.storageKey) && (Math.min(source.width || 0, source.height || 0) > 720 || (source.fps || 0) > 31);

async function setProxy(projectId, patch) {
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`source.${k}`, v]));
  await Project.updateOne({ _id: projectId, source: { $exists: true } }, { $set: set });
  const fresh = await Project.findById(projectId);
  if (fresh) publishEvent(fresh.owner, 'project:update', fresh.toSummary());
  return fresh;
}

async function encode(projectId, sourceKey) {
  const key = keys.proxy(projectId);
  const tmp = storage.tmpPath('.mp4');
  try {
    await runProcess(config.FFMPEG_PATH, buildProxyArgs(storage.resolve(sourceKey), tmp), { timeoutMs: 3 * 60 * 60_000 });
    const meta = await probeMedia(tmp);
    if (!meta.hasVideo) throw new Error('The copy has no video');
    // the source may have been replaced while this ran: only keep the copy when it still belongs to the same file
    const now = await Project.findById(projectId).select('source.storageKey source.duration');
    if (!now?.source || now.source.storageKey !== sourceKey || Math.abs((now.source.duration || 0) - meta.duration) > 1.5) { await fsp.unlink(tmp).catch(() => {}); return; }
    await storage.moveIn(tmp, key);
    await setProxy(projectId, { proxyKey: key, proxyStatus: 'ready', proxyError: undefined });
    logger.info({ projectId }, 'Editing proxy ready');
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    logger.warn({ projectId, err: err.message }, 'Editing proxy failed');
    await setProxy(projectId, { proxyStatus: 'failed', proxyError: String(err.message || err).slice(0, 500) }).catch(() => {});
  } finally {
    running.delete(projectId);
  }
}

/**
 * Makes sure the project has (or is getting) an editing proxy and returns its
 * status: 'none' (not needed), 'rendering', 'ready' or 'failed'. `retry`
 * starts a failed one again.
 */
export async function ensureProxy(project, { retry = false } = {}) {
  const src = project.source;
  const id = project._id.toString();
  if (!needsProxy(src)) return 'none';
  if (src.proxyStatus === 'ready' && src.proxyKey && (await storage.exists(src.proxyKey))) return 'ready';
  if (running.has(id)) return 'rendering';
  if (src.proxyStatus === 'failed' && !retry) return 'failed';
  running.add(id);
  await setProxy(id, { proxyStatus: 'rendering', proxyError: undefined });
  encode(id, src.storageKey); // not awaited: the editor carries on with the original until the event says it is ready
  return 'rendering';
}
