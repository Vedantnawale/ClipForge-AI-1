import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { assertPublicUrl } from './ssrf.js';
import { ProcessingError, CancelledError } from './errors.js';
import { ALLOWED_EXTENSIONS } from './magic.js';

/**
 * Downloads a direct media URL to `destPath` with SSRF protection on every
 * redirect hop, a byte cap and progress callbacks. Platform pages (YouTube,
 * Instagram, etc.) are not supported: they are not direct media files and
 * downloading from them would require bypassing platform restrictions.
 */
export async function downloadToFile(inputUrl, destPath, { maxBytes, onProgress, cancelToken, maxRedirects = 5, timeoutMs = 60 * 60_000 } = {}) {
  let url = await assertPublicUrl(inputUrl);
  let res;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      res = await fetch(url, { redirect: 'manual', signal: ctrl.signal, headers: { 'user-agent': 'ClipForgeAI/0.1 (+local)', accept: 'video/*,application/octet-stream;q=0.9,*/*;q=0.1' } }).catch((err) => {
        throw new ProcessingError(`Could not connect to ${url.hostname}: ${err.cause?.code || err.message}`, { code: 'DOWNLOAD_FAILED', permanent: false });
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc) throw new ProcessingError('Redirect without location', { code: 'DOWNLOAD_FAILED' });
        url = await assertPublicUrl(new URL(loc, url).toString()).catch((e) => { throw new ProcessingError(`Blocked redirect: ${e.message}`, { code: 'BLOCKED_URL' }); });
        continue;
      }
      break;
    }
    if (!res || !res.ok) {
      const status = res?.status;
      const hint = status === 401 || status === 403 ? ' The server refused access. ClipForge only imports files you are authorized to access; upload the file instead.' : '';
      throw new ProcessingError(`Server responded with HTTP ${status}.${hint}`, { code: 'DOWNLOAD_FAILED', permanent: status >= 400 && status < 500 });
    }
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const pathname = url.pathname.toLowerCase();
    const extOk = ALLOWED_EXTENSIONS.some((e) => pathname.endsWith(e));
    if (!type.startsWith('video/') && !(type.startsWith('application/octet-stream') && extOk)) {
      const isHtml = type.includes('text/html');
      throw new ProcessingError(
        isHtml
          ? 'The URL points to a web page, not a video file. Platform links (YouTube, Instagram, etc.) are not supported; use a direct link to a video file or upload the file.'
          : `Unsupported content type "${type || 'unknown'}". The URL must point directly to a video file.`,
        { code: 'UNSUPPORTED_URL' },
      );
    }
    const length = Number(res.headers.get('content-length')) || 0;
    if (maxBytes && length > maxBytes) throw new ProcessingError(`File is ${(length / 1048576).toFixed(0)} MB; the limit is ${(maxBytes / 1048576).toFixed(0)} MB`, { code: 'TOO_LARGE' });

    let received = 0;
    let lastCheck = 0;
    const counter = new Transform({
      async transform(chunk, _enc, cb) {
        received += chunk.length;
        if (maxBytes && received > maxBytes) return cb(new ProcessingError('Download exceeded the size limit', { code: 'TOO_LARGE' }));
        if (onProgress && length) onProgress(received / length, received);
        else if (onProgress) onProgress(null, received);
        if (cancelToken && Date.now() - lastCheck > 1500) {
          lastCheck = Date.now();
          if (await cancelToken.isCancelled()) return cb(new CancelledError());
        }
        cb(null, chunk);
      },
    });
    await pipeline(res.body, counter, fs.createWriteStream(destPath));
    return { bytes: received, contentType: type, finalUrl: url.toString() };
  } catch (err) {
    await fs.promises.unlink(destPath).catch(() => {});
    if (err instanceof ProcessingError) throw err;
    if (err.name === 'AbortError') throw new ProcessingError('Download timed out', { code: 'TIMEOUT', permanent: false });
    throw new ProcessingError(`Download failed: ${err.message}`, { code: 'DOWNLOAD_FAILED', permanent: false });
  } finally {
    clearTimeout(timer);
  }
}
