import { config } from '../../config/env.js';
import { ProcessingError, CancelledError } from '../../lib/errors.js';

/**
 * HTTP client for the Python AI service (faster-whisper). The service runs
 * transcriptions as background jobs; we poll for progress so the UI can show
 * real advancement and so cancellation is possible.
 */

async function request(path, { method = 'GET', body, timeoutMs = 15_000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.AI_SERVICE_URL}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch { json = { detail: text }; }
    if (!res.ok) {
      const detail = typeof json.detail === 'string' ? json.detail : JSON.stringify(json.detail || json);
      throw new ProcessingError(`AI service error (${res.status}): ${detail}`, { code: 'AI_SERVICE_ERROR', permanent: res.status < 500 });
    }
    return json;
  } catch (err) {
    if (err instanceof ProcessingError) throw err;
    const reason = err.name === 'AbortError' ? 'timed out' : err.cause?.code || err.message;
    throw new ProcessingError(`AI service unreachable at ${config.AI_SERVICE_URL} (${reason}). Start it with: cd ai-service && uvicorn app.main:app --port 8001`, { code: 'AI_SERVICE_DOWN', permanent: false });
  } finally {
    clearTimeout(t);
  }
}

export async function aiHealth() {
  try {
    const h = await request('/health', { timeoutMs: 5000 });
    return { available: true, ...h };
  } catch (err) {
    return { available: false, error: err.message };
  }
}

/**
 * @param {object} p
 * @param {string} p.audioPath absolute path readable by the AI service (same machine)
 * @param {'auto'|'hi'|'hinglish'|'en'} p.languageMode
 * @param {number} p.duration audio duration in seconds (for progress)
 * @param {(progress:number, info:object)=>void} p.onProgress
 * @param {{isCancelled:()=>Promise<boolean>}} p.cancelToken
 */
export async function transcribeAudio({ audioPath, languageMode = 'auto', duration, onProgress, cancelToken, pollMs = 2000 }) {
  const started = await request('/transcribe', { method: 'POST', body: { audio_path: audioPath, language_mode: languageMode, duration }, timeoutMs: 30_000 });
  const jobId = started.job_id;
  const deadline = Date.now() + config.TRANSCRIBE_TIMEOUT_MIN * 60_000;

  for (;;) {
    if (cancelToken && (await cancelToken.isCancelled())) {
      await request(`/transcribe/${jobId}/cancel`, { method: 'POST' }).catch(() => {});
      throw new CancelledError();
    }
    if (Date.now() > deadline) {
      await request(`/transcribe/${jobId}/cancel`, { method: 'POST' }).catch(() => {});
      throw new ProcessingError(`Transcription exceeded ${config.TRANSCRIBE_TIMEOUT_MIN} minutes`, { code: 'TIMEOUT', permanent: true });
    }
    const status = await request(`/transcribe/${jobId}`);
    if (onProgress) onProgress(Number(status.progress) || 0, status);
    if (status.status === 'completed') return status.result;
    if (status.status === 'failed') throw new ProcessingError(status.error || 'Transcription failed', { code: status.error_code || 'TRANSCRIBE_FAILED', permanent: true });
    if (status.status === 'cancelled') throw new CancelledError();
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Face/person regions for layout framing. Synchronous on the AI side (OpenCV
 * Haar cascades on a few sampled frames); returns normalised regions.
 */
export async function detectFaces({ videoPath, start, end, samples = 8, maxRegions = 3 }) {
  return request('/detect-faces', { method: 'POST', body: { video_path: videoPath, start, end, samples, max_regions: maxRegions }, timeoutMs: 120_000 });
}

/**
 * Per-shot framing analysis: people with time tracks and a screen-content
 * score for each shot. `shots` are absolute [start,end] pairs from detectShots.
 * Slow-ish (about 3x realtime on CPU for the sampled frames), so the timeout is generous.
 */
export async function analyzeFraming({ videoPath, start, end, shots, step = 0.5, maxRegions = 3 }) {
  return request('/analyze-framing', { method: 'POST', body: { video_path: videoPath, start, end, shots, step, max_regions: maxRegions }, timeoutMs: 20 * 60_000 });
}
