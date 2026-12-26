import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { ProcessingError, CancelledError } from './errors.js';
import { themePicture, themeFinish, hasEffects } from './themeFilters.js';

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

/** Pauses inside [start, end] of a media file, as absolute timestamps of that file (reads only that range). */
export async function detectSilencesIn(input, start, end, { noiseDb = -35, minDuration = 0.5 } = {}, opts = {}) {
  const duration = end - start;
  if (!(duration > 0)) return [];
  const args = ['-hide_banner', '-nostdin', '-ss', start.toFixed(3), '-t', duration.toFixed(3), '-i', input, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minDuration}`, '-f', 'null', '-'];
  const { stderr } = await runProcess(config.FFMPEG_PATH, args, { ...opts, timeoutMs: 10 * 60_000 });
  const r3 = (n) => Math.round(n * 1000) / 1000;
  return parseSilences(stderr).map((s) => ({ start: r3(start + Math.max(0, s.start)), end: r3(Math.min(end, start + s.end)) })).filter((s) => s.end > s.start);
}

/** Average loudness (dB) of [start, end] of a file's audio, or null when it cannot be measured. */
export async function meanVolume(input, start, end) {
  const args = ['-hide_banner', '-nostdin', '-ss', start.toFixed(3), '-t', (end - start).toFixed(3), '-i', input, '-vn', '-af', 'volumedetect', '-f', 'null', '-'];
  const { stderr } = await runProcess(config.FFMPEG_PATH, args, { timeoutMs: 10 * 60_000 });
  const m = /mean_volume:\s*(-?[\d.]+) dB/.exec(stderr);
  return m ? Number(m[1]) : null;
}

/**
 * The level under which a stretch counts as a pause, for a recording whose
 * average loudness is `mean` dB: 14 dB below the average, so a room with a
 * steady background hum still has findable pauses (a fixed -35 dB finds none
 * there), kept between -60 and -20 dB.
 */
export const pauseThreshold = (mean) => (Number.isFinite(mean) ? Math.max(-60, Math.min(-20, Math.round(mean - 14))) : -35);

/** Runs a process and resolves with its raw stdout (runProcess keeps text only). */
function runBinary(bin, args, { timeoutMs = 120_000, maxBytes = 64 * 1048576 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const chunks = [];
    let size = 0, stderr = '', done = false;
    const end = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); end(reject, new ProcessingError('The process took too long', { code: 'TIMEOUT' })); }, timeoutMs);
    child.stdout.on('data', (d) => { size += d.length; if (size > maxBytes) { child.kill('SIGKILL'); end(reject, new ProcessingError('Too much output', { code: 'OUTPUT_TOO_LARGE' })); } else chunks.push(d); });
    child.stderr.on('data', (d) => { if (stderr.length < MAX_STDERR) stderr += d.toString(); });
    child.on('error', (err) => end(reject, new ProcessingError(`Could not start ${path.basename(bin)}: ${err.message}`, { code: 'SPAWN_FAILED' })));
    child.on('close', (code) => (code === 0 ? end(resolve, Buffer.concat(chunks)) : end(reject, new ProcessingError(`${path.basename(bin)} failed: ${stderr.trim().split('\n').pop() || `exit ${code}`}`, { code: 'PROCESS_FAILED' }))));
  });
}

/** Loudest sample of each of `buckets` equal slices of a decoded PCM buffer (signed 16-bit mono), scaled so the loudest slice is 1. */
export function peaksFromPcm(buf, buckets) {
  const samples = Math.floor(buf.length / 2);
  const n = Math.max(1, Math.min(buckets, samples || 1));
  const peaks = new Array(n).fill(0);
  for (let i = 0; i < samples; i += 1) {
    const v = Math.abs(buf.readInt16LE(i * 2));
    const b = Math.min(n - 1, Math.floor((i / samples) * n));
    if (v > peaks[b]) peaks[b] = v;
  }
  const top = Math.max(1, ...peaks);
  return peaks.map((p) => Math.round((p / top) * 100) / 100);
}

/** Waveform of [start, start + duration] of a file's audio: `buckets` values 0..1 (4 kHz mono is plenty for a drawing). */
export async function audioPeaks(input, { start = 0, duration, buckets = 600 } = {}) {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error'];
  if (start > 0) args.push('-ss', start.toFixed(3));
  if (duration > 0) args.push('-t', duration.toFixed(3));
  args.push('-i', input, '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', 'pipe:1');
  return peaksFromPcm(await runBinary(config.FFMPEG_PATH, args, { timeoutMs: 5 * 60_000 }), Math.max(10, Math.min(4000, Math.round(buckets))));
}

/** Width and height of a still image (png, jpg, webp), or a ProcessingError when the file is not a picture. */
export async function probeImage(filePath) {
  const { stdout } = await runProcess(config.FFPROBE_PATH, ['-v', 'error', '-print_format', 'json', '-show_streams', filePath], { timeoutMs: 30_000 });
  let json;
  try { json = JSON.parse(stdout); } catch { json = {}; }
  const v = (json.streams || []).find((s) => s.codec_type === 'video' && s.width > 0 && s.height > 0);
  if (!v) throw new ProcessingError('The file is not a readable image', { code: 'BAD_IMAGE' });
  return { width: v.width, height: v.height };
}

/**
 * A light copy of a source video for the editor only: 720p, 30 fps and a
 * keyframe every second, so the browser opens it and seeks in it quickly.
 * Same timestamps and aspect ratio as the original; exports never use it.
 */
export function buildProxyArgs(input, output, { height = 720 } = {}) {
  return ['-hide_banner', '-nostdin', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `scale=-2:${height}:flags=bilinear,fps=30`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', '-threads', String(Math.max(2, config.FFMPEG_THREADS || 0)), '-map_metadata', '-1', '-progress', 'pipe:1', '-loglevel', 'error', output];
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

  const shortSides = { '480p': 480, '720p': 720, '1080p': 1080, '2160p': 2160 };
  let ow = cw, oh = ch;
  const target = shortSides[resolution];
  if (target) {
    const short = Math.min(cw, ch);
    // never upscale, except for 4K: nearly every source is smaller, so 4K is always an upscale to the full size
    const scale = resolution === '2160p' ? target / short : Math.min(1, target / short);
    ow = even(cw * scale); oh = even(ch * scale);
    // 4K lands on the exact size for the shape (2160×3840 for 9:16), whatever rounding the crop had
    if (resolution === '2160p') { const r = RATIOS[aspectRatio] || cw / ch; if (cw <= ch) { ow = target; oh = even(target / r); } else { oh = target; ow = even(target * r); } }
  }
  return { crop: { w: cw, h: ch, x: cx, y: cy }, width: ow, height: oh, needsCrop: cw !== sw || ch !== sh };
}

/**
 * Studio look filters for a finished W×H frame: light noise smoothing, a colour
 * grade, sharpening, and a vignette centred on the person so the face reads as
 * lit and the edges fall darker. Returns [] when the look is off.
 */
export function lookFilters(look, width, height) {
  if (!look?.enabled) return [];
  const a = clamp01(look.amount ?? 0.6), f = clamp01(look.faceLight ?? 0.6);
  const x = clamp01(look.lightX ?? 0.5), y = clamp01(look.lightY ?? 0.36);
  const out = [];
  if (a > 0) {
    const big = Math.min(width, height) >= 1440;
    out.push('hqdn3d=1.5:1.5:4:4');
    out.push(`eq=contrast=${(1 + 0.12 * a).toFixed(3)}:saturation=${(1 + 0.22 * a).toFixed(3)}:gamma=${(1 + 0.08 * f).toFixed(3)}`);
    out.push(`unsharp=${big ? '7:7' : '5:5'}:${(1.1 * a).toFixed(2)}:5:5:0`);
  } else if (f > 0) out.push(`eq=gamma=${(1 + 0.08 * f).toFixed(3)}`);
  // the fall-off follows the frame's shape, so a tall frame does not go black at the bottom
  if (f > 0) out.push(`vignette=angle=${(0.75 * f).toFixed(3)}:x0=w*${x.toFixed(3)}:y0=h*${y.toFixed(3)}:aspect=${Math.max(0.5, Math.min(2, width / height)).toFixed(4)}`);
  return out;
}

function clamp01(n) { return Math.max(0, Math.min(1, Number(n) || 0)); }

/** The libass filter for a caption file; `fontsDir` makes the bundled fonts available to it. */
export function subtitlesFilter(assPath, fontsDir) {
  return `subtitles='${escapeFilterPath(assPath)}'${fontsDir ? `:fontsdir='${escapeFilterPath(fontsDir)}'` : ''}`;
}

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
 *
 * `theme` (see shared/themes) adds its picture effects and scene; `assBackPath`
 * holds the captions that go behind the picture card of a card scene, `fontsDir`
 * the folder of the bundled caption fonts and `fps` the frame rate of the source
 * (a card scene is built on a generated page, which needs one).
 */
export function buildRenderArgs({ input, output, start, end, frame, layout, segments, assPath, audioEnabled = true, volume = 1, format = 'mp4', hasAudio = true, preset = 'veryfast', crf = 23, fast = false, still = false, theme = null, assBackPath = null, fontsDir = null, fps = 30 }) {
  if (!(end > start)) throw new ProcessingError('Invalid clip range', { code: 'BAD_RANGE' });
  const duration = end - start;
  const segs = (segments || []).filter((s) => s?.layout?.bands?.length && s.end > s.start);
  const lay = (segs.length ? segs[0].layout : null) || layout || (frame ? { width: frame.width, height: frame.height, stack: null, bands: [{ crop: frame.crop, out: { x: 0, y: 0, w: frame.width, h: frame.height }, mode: 'crop', needsCrop: frame.needsCrop }] } : null);
  if (!lay?.bands?.length) throw new ProcessingError('A frame, layout or segments are required', { code: 'BAD_FRAME' });
  const post = [];
  if (assPath) post.push(subtitlesFilter(assPath, fontsDir));
  post.push('format=yuv420p');
  const themed = !still && hasEffects(theme);

  const args = ['-hide_banner', '-nostdin', '-y', '-ss', start.toFixed(3), '-i', input, '-t', duration.toFixed(3)];
  const single = segs.length <= 1;
  const only = single ? (segs[0]?.layout || lay) : null;
  if (single && isSimple(only) && !themed) {
    const b = only.bands[0];
    const filters = [];
    const moving = b.keyframes?.length > 1;
    if (moving || (b.needsCrop !== false && (b.needsCrop || b.crop.x || b.crop.y || b.crop.w !== only.width || b.crop.h !== only.height))) filters.push(cropFilter(b));
    if (only.width !== b.crop.w || only.height !== b.crop.h) filters.push(`scale=${only.width}:${only.height}:flags=bicubic`);
    filters.push(...post);
    args.push('-vf', filters.join(','));
  } else {
    const parts = single ? layoutChain(only, '[0:v]', '[v]', '') : framedChain('[0:v]', '[v]', '', { segments: segs, duration });
    let cur = '[v]';
    if (themed) {
      // the theme works on a steady frame rate and square pixels, like the timeline render
      const W = (only || lay).width, H = (only || lay).height;
      const rate = fps > 0 ? Math.round(fps * 1000) / 1000 : 30;
      parts.push(`[v]fps=${rate},format=yuv420p,setsar=1[vn]`);
      const pic = themePicture({ theme, W, H, fps: rate, duration, inLabel: '[vn]', assBackPath, fontsDir });
      const fin = themeFinish({ theme, W, H, fps: rate, duration, inLabel: pic.out });
      parts.push(...pic.parts, ...fin.parts);
      cur = fin.out;
    }
    parts.push(`${cur}${post.join(',')}[vout]`);
    args.push('-filter_complex', parts.join(';'), '-map', '[vout]');
    if (audioEnabled && hasAudio && !still) args.push('-map', '0:a:0');
  }
  // `still`: one framed picture (a cover image) instead of a video
  if (still) args.push('-frames:v', '1', '-q:v', '2', '-an');
  else args.push(...encodingArgs({ format, fast, preset, crf, audio: audioEnabled && hasAudio, volume }));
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

/** Arguments that repack an MP4's first video stream and its audio, untouched, with the index at the front (plays and seeks at once in a browser). */
export function buildRepackArgs(input, output) {
  return ['-hide_banner', '-nostdin', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', '-map_metadata', '0', '-loglevel', 'error', output];
}

/**
 * Repacks `filePath` in place for browser playback (no re-encode: same
 * frames, same timestamps). The original is only replaced when the copy
 * probes with the same length; on any failure the file is left as it was.
 * Returns true when the file was replaced.
 */
export async function repackForWeb(filePath) {
  const tmp = `${filePath}.repack.mp4`;
  try {
    const before = await probeMedia(filePath);
    await runProcess(config.FFMPEG_PATH, buildRepackArgs(filePath, tmp), { timeoutMs: 30 * 60_000 });
    const after = await probeMedia(tmp);
    if (!after.hasVideo || after.hasAudio !== before.hasAudio || Math.abs(after.duration - before.duration) > 1) throw new ProcessingError('Repacked file does not match the original', { code: 'REPACK_MISMATCH' });
    await fsp.rename(tmp, filePath);
    return true;
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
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
