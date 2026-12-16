import { spawn } from 'node:child_process';
import path from 'node:path';
import { config } from '../config/env.js';
import { ProcessingError, CancelledError } from './errors.js';

/**
 * FFmpeg / FFprobe helpers. Every command is built as an argument array and
 * spawned without a shell, so user-controlled values can never be interpreted
 * as shell syntax. No watermark or overlay is ever added.
 */

const MAX_STDERR = 16 * 1024;

export function runProcess(bin, args, { onProgress, signal, cancelToken, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer;
    let cancelPoll;

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(cancelPoll);
      fn(val);
    };
    const kill = () => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    };

    if (timeoutMs) timer = setTimeout(() => { kill(); finish(reject, new ProcessingError(`${path.basename(bin)} timed out`, { code: 'TIMEOUT', permanent: false })); }, timeoutMs);
    if (signal) signal.addEventListener('abort', () => { kill(); finish(reject, new CancelledError()); }, { once: true });
    if (cancelToken) {
      cancelPoll = setInterval(async () => {
        if (await cancelToken.isCancelled()) { kill(); finish(reject, new CancelledError()); }
      }, 1500);
    }

    child.stdout.on('data', (d) => {
      const text = d.toString();
      stdout += text;
      if (onProgress) {
        for (const line of text.split(/\r?\n/)) {
          const m = /^out_time_us=(\d+)/.exec(line);
          if (m) onProgress(Number(m[1]) / 1e6);
        }
      }
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > MAX_STDERR) stderr = stderr.slice(-MAX_STDERR);
    });
    child.on('error', (err) => {
      const msg = err.code === 'ENOENT' ? `${bin} not found. Install FFmpeg and set FFMPEG_PATH/FFPROBE_PATH.` : err.message;
      finish(reject, new ProcessingError(msg, { code: 'FFMPEG_MISSING' }));
    });
    child.on('close', (code) => {
      if (code === 0) return finish(resolve, { stdout, stderr });
      finish(reject, new ProcessingError(`${path.basename(bin)} exited with code ${code}`, {
        code: 'FFMPEG_FAILED',
        permanent: true,
        details: stderr.split('\n').filter(Boolean).slice(-12).join('\n'),
      }));
    });
  });
}

/** Probes any media file (video, audio-only, or both). Attached-picture streams (album art) do not count as video. */
export async function probeMedia(filePath) {
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath];
  const { stdout } = await runProcess(config.FFPROBE_PATH, args, { timeoutMs: 60_000 });
  let json;
  try { json = JSON.parse(stdout); } catch { throw new ProcessingError('Could not parse ffprobe output', { code: 'PROBE_FAILED' }); }
  const video = (json.streams || []).find((s) => s.codec_type === 'video' && !(Number(s.disposition?.attached_pic) === 1));
  const audio = (json.streams || []).find((s) => s.codec_type === 'audio');
  if (!video && !audio) throw new ProcessingError('No video or audio stream found in the file', { code: 'NO_STREAMS' });
  const duration = Number(json.format?.duration) || Number(video?.duration) || Number(audio?.duration) || 0;
  if (!(duration > 0)) throw new ProcessingError('Could not determine media duration', { code: 'PROBE_FAILED' });
  let width = 0, height = 0, fps = 0;
  if (video) {
    const fpsParts = (video.avg_frame_rate || video.r_frame_rate || '0/1').split('/').map(Number);
    fps = fpsParts[1] ? fpsParts[0] / fpsParts[1] : 0;
    let rotation = 0;
    const rot = video.tags?.rotate ?? video.side_data_list?.find((s) => s.rotation !== undefined)?.rotation;
    if (rot !== undefined) rotation = Math.abs(Number(rot)) % 360;
    const swap = rotation === 90 || rotation === 270;
    width = swap ? video.height : video.width;
    height = swap ? video.width : video.height;
  }
  return {
    duration,
    width,
    height,
    fps: Math.round(fps * 100) / 100,
    hasVideo: Boolean(video),
    videoCodec: video?.codec_name || null,
    audioCodec: audio?.codec_name || null,
    hasAudio: Boolean(audio),
    sizeBytes: Number(json.format?.size) || 0,
    bitrate: Number(json.format?.bit_rate) || 0,
    container: json.format?.format_name || '',
  };
}

export async function probe(filePath) {
  const meta = await probeMedia(filePath);
  if (!meta.hasVideo) throw new ProcessingError('No video stream found in the file', { code: 'NO_VIDEO_STREAM' });
  return meta;
}

export function buildExtractAudioArgs(input, output) {
  return ['-hide_banner', '-nostdin', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-threads', String(config.FFMPEG_THREADS || 1), '-progress', 'pipe:1', '-loglevel', 'error', output];
}

export async function extractAudio(input, output, opts = {}) {
  return runProcess(config.FFMPEG_PATH, buildExtractAudioArgs(input, output), { ...opts, timeoutMs: 30 * 60_000 });
}

/** Parse silencedetect output into [{start,end}] intervals. */
export function parseSilences(stderr) {
  const out = [];
  let cur = null;
  for (const line of String(stderr).split('\n')) {
    const s = /silence_start:\s*([\d.]+)/.exec(line);
    const e = /silence_end:\s*([\d.]+)/.exec(line);
    if (s) cur = { start: Number(s[1]) };
    if (e && cur) { cur.end = Number(e[1]); out.push(cur); cur = null; }
  }
  return out;
}

export async function detectSilences(audioPath, { noiseDb = -35, minDuration = 0.6 } = {}, opts = {}) {
  const args = ['-hide_banner', '-nostdin', '-i', audioPath, '-af', `silencedetect=noise=${noiseDb}dB:d=${minDuration}`, '-f', 'null', '-'];
  const { stderr } = await runProcess(config.FFMPEG_PATH, args, { ...opts, timeoutMs: 15 * 60_000 });
  return parseSilences(stderr);
}

/** Parse scene-change timestamps (showinfo pts_time lines) from ffmpeg stderr. */
export function parseSceneCuts(stderr) {
  const out = [];
  for (const line of String(stderr).split('\n')) {
    const m = /pts_time:\s*([\d.]+)/.exec(line);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

/**
 * Camera cuts inside [start,end] of a video, as absolute source timestamps.
 * Runs FFmpeg's scene detector on a 320px-wide copy (about 15x realtime on CPU).
 */
export async function detectShots(input, start, end, { threshold = 0.25 } = {}, opts = {}) {
  const duration = end - start;
  if (!(duration > 0)) return [];
  const args = ['-hide_banner', '-nostdin', '-ss', start.toFixed(3), '-t', duration.toFixed(3), '-i', input, '-vf', `scale=320:-2,select='gt(scene,${threshold})',showinfo`, '-an', '-f', 'null', '-'];
  const { stderr } = await runProcess(config.FFMPEG_PATH, args, { ...opts, timeoutMs: 20 * 60_000 });
  return parseSceneCuts(stderr).map((t) => Math.round((start + t) * 1000) / 1000);
}

const RATIOS = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '4:5': 4 / 5 };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Computes crop + output dimensions for an aspect ratio.
 * focusX/focusY (0..1) pan the crop window across the source.
 */
export function computeFrame(source, { aspectRatio = 'source', focusX = 0.5, focusY = 0.5, resolution = '720p' } = {}) {
  const sw = source.width, sh = source.height;
  if (!(sw > 0 && sh > 0)) throw new ProcessingError('Source dimensions unknown', { code: 'BAD_SOURCE' });
  const srcRatio = sw / sh;
  const ratio = RATIOS[aspectRatio] || srcRatio;
  let cw = sw, ch = sh, cx = 0, cy = 0;
  if (Math.abs(ratio - srcRatio) > 0.001) {
    if (srcRatio > ratio) { cw = Math.floor(sh * ratio); cx = Math.floor((sw - cw) * clamp01(focusX)); }
    else { ch = Math.floor(sw / ratio); cy = Math.floor((sh - ch) * clamp01(focusY)); }
  }
  cw = even(cw); ch = even(ch);
  cx = Math.max(0, Math.min(sw - cw, cx)); cy = Math.max(0, Math.min(sh - ch, cy));

  const shortSides = { '480p': 480, '720p': 720, '1080p': 1080 };
  let ow = cw, oh = ch;
  const target = shortSides[resolution];
  if (target) {
    const short = Math.min(cw, ch);
    const scale = Math.min(1, target / short); // never upscale
    ow = even(cw * scale); oh = even(ch * scale);
  }
  return { crop: { w: cw, h: ch, x: cx, y: cy }, width: ow, height: oh, needsCrop: cw !== sw || ch !== sh };
}

function clamp01(n) { return Math.max(0, Math.min(1, Number(n) || 0)); }

/** Escape a path for use inside an ffmpeg filter option value. */
export function escapeFilterPath(p) {
  return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(3));

/**
 * Piecewise-linear FFmpeg expression in `t` through keyframes [{t, v}] (sorted).
 * Before the first key it holds the first value, after the last the last one.
 * Example: keys [{t:0,v:0},{t:1,v:200}] -> if(lt(t,1),0+(200-0)*(t-0)/1,200)
 */
export function keyframeExpr(keys, pick) {
  if (!keys?.length) return '0';
  const vals = keys.map((k) => ({ t: k.t, v: pick(k) }));
  if (vals.every((k) => k.v === vals[0].v)) return fmt(vals[0].v);
  const last = vals[vals.length - 1];
  let expr = fmt(last.v);
  for (let i = vals.length - 2; i >= 0; i -= 1) {
    const a = vals[i], b = vals[i + 1];
    const span = Math.max(0.001, b.t - a.t);
    const seg = a.v === b.v ? fmt(a.v) : `${fmt(a.v)}+(${fmt(b.v - a.v)})*(t-${fmt(a.t)})/${fmt(span)}`;
    expr = `if(lt(t,${fmt(b.t)}),${seg},${expr})`;
  }
  return expr;
}

/** crop filter for a band: fixed when the band has no keyframes, else x/y follow the keyframes. */
function cropFilter(b) {
  if (b.keyframes?.length > 1) {
    return `crop=${b.crop.w}:${b.crop.h}:x='${keyframeExpr(b.keyframes, (k) => k.x)}':y='${keyframeExpr(b.keyframes, (k) => k.y)}'`;
  }
  return `crop=${b.crop.w}:${b.crop.h}:${b.crop.x}:${b.crop.y}`;
}

/** Whether a layout can be rendered with a plain -vf chain (one static crop band). */
function isSimple(lay) {
  return lay.bands.length === 1 && lay.bands[0].mode === 'crop';
}

/**
 * filter_complex parts that turn the labelled stream `inLabel` into the layout's
 * output frame `outLabel`. `tag` keeps labels unique across segments.
 */
export function layoutChain(lay, inLabel, outLabel, tag) {
  const parts = [];
  const n = lay.bands.length;
  const one = n === 1 && lay.bands[0].mode !== 'fitblur';
  const srcLabels = one ? [inLabel] : lay.bands.map((_, i) => `[${tag}s${i}]`);
  if (!one) {
    // fitblur needs two copies of the same band: blurred background + sharp foreground.
    const copies = lay.bands.map((b) => (b.mode === 'fitblur' ? 2 : 1)).reduce((a, b) => a + b, 0);
    const labels = [];
    lay.bands.forEach((b, i) => { labels.push(`[${tag}s${i}]`); if (b.mode === 'fitblur') labels.push(`[${tag}g${i}]`); });
    parts.push(`${inLabel}split=${copies}${labels.join('')}`);
  }
  lay.bands.forEach((b, i) => {
    if (b.mode === 'fitblur' && b.scaled) {
      const W = b.out.w, H = b.out.h;
      parts.push(`[${tag}g${i}]scale=${W}:${H}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${W}:${H},boxblur=luma_radius=24:luma_power=2:chroma_radius=12:chroma_power=2,eq=brightness=-0.08[${tag}bg${i}]`);
      parts.push(`${srcLabels[i]}scale=${b.scaled.w}:${b.scaled.h}:flags=bicubic[${tag}fg${i}]`);
      parts.push(`[${tag}bg${i}][${tag}fg${i}]overlay=${Math.round((W - b.scaled.w) / 2)}:${Math.round((H - b.scaled.h) / 2)},setsar=1[${tag}b${i}]`);
      return;
    }
    const chain = [cropFilter(b)];
    if (b.mode === 'fit' && b.scaled) {
      chain.push(`scale=${b.scaled.w}:${b.scaled.h}:flags=bicubic`);
      chain.push(`pad=${b.out.w}:${b.out.h}:${Math.round((b.out.w - b.scaled.w) / 2)}:${Math.round((b.out.h - b.scaled.h) / 2)}:black`);
    } else {
      chain.push(`scale=${b.out.w}:${b.out.h}:flags=bicubic`);
    }
    if (n === 1) chain.push('setsar=1');
    parts.push(`${srcLabels[i]}${chain.join(',')}[${tag}b${i}]`);
  });
  if (n > 1) parts.push(`${lay.bands.map((_, i) => `[${tag}b${i}]`).join('')}${lay.stack === 'h' ? 'hstack' : 'vstack'}=inputs=${n},setsar=1${outLabel}`);
  else parts[parts.length - 1] = parts[parts.length - 1].replace(`[${tag}b0]`, outLabel);
  return parts;
}

/**
 * filter_complex parts that frame a (trimmed, zero-based) stream `inLabel` into
 * `outLabel`: either one layout for the whole stream or per-shot `segments`
 * [{start,end,layout}] (times relative to the stream start) that are trimmed,
 * framed and concatenated. Used by clip renders and by timeline items.
 */
export function framedChain(inLabel, outLabel, tag, { layout, segments, duration }) {
  const segs = (segments || []).filter((s) => s?.layout?.bands?.length && s.end > s.start);
  if (segs.length <= 1) return layoutChain(segs[0]?.layout || layout, inLabel, outLabel, tag);
  const n = segs.length;
  const parts = [`${inLabel}split=${n}${segs.map((_, i) => `[${tag}p${i}]`).join('')}`];
  segs.forEach((seg, i) => {
    const segEnd = i === n - 1 && duration ? Math.max(duration, seg.end) : seg.end;
    parts.push(`[${tag}p${i}]trim=start=${fmt(Math.max(0, seg.start))}:end=${fmt(segEnd)},setpts=PTS-STARTPTS[${tag}t${i}]`);
    parts.push(...layoutChain(seg.layout, `[${tag}t${i}]`, `[${tag}v${i}]`, `${tag}q${i}`));
  });
  parts.push(`${segs.map((_, i) => `[${tag}v${i}]`).join('')}concat=n=${n}:v=1:a=0${outLabel}`);
  return parts;
}

/** Encoder + container arguments shared by every render. */
export function encodingArgs({ format = 'mp4', fast = false, preset = 'veryfast', crf = 23, audio = true, volume = 1 }) {
  const args = ['-threads', String(config.FFMPEG_THREADS || 1)];
  if (format === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', String(fast ? 36 : 32), '-deadline', 'realtime', '-cpu-used', fast ? '8' : '5', '-row-mt', '1');
  } else {
    args.push('-c:v', 'libx264', '-preset', fast ? 'ultrafast' : preset, '-crf', String(fast ? 28 : crf), '-movflags', '+faststart');
  }
  if (!audio) {
    args.push('-an');
  } else {
    if (Math.abs(volume - 1) > 0.001) args.push('-af', `volume=${Math.max(0, Math.min(2, volume)).toFixed(3)}`);
    if (format === 'webm') args.push('-c:a', 'libopus', '-b:a', '96k');
    else args.push('-c:a', 'aac', '-b:a', fast ? '96k' : '160k', '-ac', '2');
  }
  return args;
}

/**
 * Builds the argument array for rendering a clip. Pure function (no I/O) so it
 * can be unit-tested. Pass one of:
 *   `frame`    from computeFrame: a single crop
 *   `layout`   from computeLayout: one or more bands stacked with filter_complex
 *   `segments` [{start,end,layout}] with times relative to `start`: each segment
 *              is trimmed, framed with its own layout (bands may carry crop
 *              keyframes) and the pieces are concatenated, so the layout can
 *              change at every camera cut without touching the audio.
 * `assPath` is optional.
 */
export function buildRenderArgs({ input, output, start, end, frame, layout, segments, assPath, audioEnabled = true, volume = 1, format = 'mp4', hasAudio = true, preset = 'veryfast', crf = 23, fast = false }) {
  if (!(end > start)) throw new ProcessingError('Invalid clip range', { code: 'BAD_RANGE' });
  const duration = end - start;
  const segs = (segments || []).filter((s) => s?.layout?.bands?.length && s.end > s.start);
  const lay = (segs.length ? segs[0].layout : null) || layout || (frame ? { width: frame.width, height: frame.height, stack: null, bands: [{ crop: frame.crop, out: { x: 0, y: 0, w: frame.width, h: frame.height }, mode: 'crop', needsCrop: frame.needsCrop }] } : null);
  if (!lay?.bands?.length) throw new ProcessingError('A frame, layout or segments are required', { code: 'BAD_FRAME' });
  const post = [];
  if (assPath) post.push(`subtitles='${escapeFilterPath(assPath)}'`);
  post.push('format=yuv420p');

  const args = ['-hide_banner', '-nostdin', '-y', '-ss', start.toFixed(3), '-i', input, '-t', duration.toFixed(3)];
  const single = segs.length <= 1;
  const only = single ? (segs[0]?.layout || lay) : null;
  if (single && isSimple(only)) {
    const b = only.bands[0];
    const filters = [];
    const moving = b.keyframes?.length > 1;
    if (moving || (b.needsCrop !== false && (b.needsCrop || b.crop.x || b.crop.y || b.crop.w !== only.width || b.crop.h !== only.height))) filters.push(cropFilter(b));
    if (only.width !== b.crop.w || only.height !== b.crop.h) filters.push(`scale=${only.width}:${only.height}:flags=bicubic`);
    filters.push(...post);
    args.push('-vf', filters.join(','));
  } else {
    const parts = single ? layoutChain(only, '[0:v]', '[v]', '') : framedChain('[0:v]', '[v]', '', { segments: segs, duration });
    parts.push(`[v]${post.join(',')}[vout]`);
    args.push('-filter_complex', parts.join(';'), '-map', '[vout]');
    if (audioEnabled && hasAudio) args.push('-map', '0:a:0');
  }
  args.push(...encodingArgs({ format, fast, preset, crf, audio: audioEnabled && hasAudio, volume }));
  args.push('-map_metadata', '-1', '-progress', 'pipe:1', '-loglevel', 'error', output);
  return args;
}

export async function renderClip(params, { onProgress, cancelToken } = {}) {
  const args = buildRenderArgs(params);
  const duration = params.end - params.start;
  return runProcess(config.FFMPEG_PATH, args, {
    cancelToken,
    timeoutMs: 60 * 60_000,
    onProgress: onProgress ? (t) => onProgress(Math.max(0, Math.min(1, t / duration))) : undefined,
  });
}

export async function makeThumbnail(input, output, atSeconds, width = 480) {
  const args = ['-hide_banner', '-nostdin', '-y', '-ss', Math.max(0, atSeconds).toFixed(3), '-i', input, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', '-loglevel', 'error', output];
  return runProcess(config.FFMPEG_PATH, args, { timeoutMs: 60_000 });
}

let capabilityCache;
export async function ffmpegCapabilities() {
  if (capabilityCache) return capabilityCache;
  try {
    const { stdout: version } = await runProcess(config.FFMPEG_PATH, ['-version'], { timeoutMs: 10_000 });
    const { stdout: encoders } = await runProcess(config.FFMPEG_PATH, ['-hide_banner', '-encoders'], { timeoutMs: 10_000 });
    const { stdout: filters } = await runProcess(config.FFMPEG_PATH, ['-hide_banner', '-filters'], { timeoutMs: 10_000 });
    const has = (s) => encoders.includes(` ${s} `);
    capabilityCache = {
      available: true,
      version: version.split('\n')[0],
      formats: ['mp4', ...(has('libvpx-vp9') && has('libopus') ? ['webm'] : [])],
      h264: has('libx264'),
      subtitles: /\bsubtitles\b/.test(filters),
    };
  } catch (err) {
    capabilityCache = { available: false, error: err.message, formats: [], subtitles: false };
  }
  return capabilityCache;
}
