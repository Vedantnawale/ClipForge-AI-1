/** Time-range helpers shared by API validation, highlight selection and rendering. */

export function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/**
 * Validates a clip range against the source duration.
 * Returns { start, end } rounded, or throws an Error with a user-safe message.
 */
export function validateRange(start, end, sourceDuration, { minDuration = 1, maxDuration = 600 } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error('Start and end must be numbers');
  if (start < 0) throw new Error('Start must be >= 0');
  if (end <= start) throw new Error('End must be after start');
  if (Number.isFinite(sourceDuration) && sourceDuration > 0 && end > sourceDuration + 0.05) {
    throw new Error(`End (${round3(end)}s) exceeds source duration (${round3(sourceDuration)}s)`);
  }
  const dur = end - start;
  if (dur < minDuration) throw new Error(`Clip must be at least ${minDuration}s long`);
  if (dur > maxDuration) throw new Error(`Clip must be at most ${maxDuration}s long`);
  return { start: round3(start), end: round3(Math.min(end, sourceDuration || end)) };
}

/** Clamp caption segments to a window and convert to clip-relative times (word timings included). */
export function captionsRelativeTo(captions, start, end) {
  const out = [];
  for (const c of captions || []) {
    if (!c || typeof c.text !== 'string') continue;
    const s = Math.max(c.start, start);
    const e = Math.min(c.end, end);
    if (e - s < 0.15) continue;
    const text = c.text.trim();
    if (!text) continue;
    const item = { start: round3(s - start), end: round3(e - start), text };
    if (Array.isArray(c.words) && c.words.length) {
      const words = [];
      for (const w of c.words) {
        if (!w || typeof w.text !== 'string' || !w.text.trim()) continue;
        const ws = Math.max(Number(w.start), start), we = Math.min(Number(w.end), end);
        if (!(we > ws)) continue;
        words.push({ start: round3(ws - start), end: round3(we - start), text: w.text.trim() });
      }
      if (words.length) item.words = words;
    }
    out.push(item);
  }
  return out;
}

export function formatTimestamp(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const parts = [m, s].map((v) => String(v).padStart(2, '0'));
  return h > 0 ? `${h}:${parts.join(':')}` : parts.join(':');
}

/** ASS timestamp H:MM:SS.cc */
export function assTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec - Math.floor(sec)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}
