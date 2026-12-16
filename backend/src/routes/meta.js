import { Router } from 'express';
import { config } from '../config/env.js';
import { dbState } from '../config/db.js';
import { pingRedis } from '../config/redis.js';
import { ffmpegCapabilities } from '../lib/ffmpeg.js';
import { aiHealth } from '../ai/transcription/client.js';
import { listStrategies } from '../ai/highlight/index.js';
import { asyncHandler } from '../lib/errors.js';
import { ASPECT_RATIOS, LANGUAGE_MODES, RESOLUTIONS, TRANSCRIPT_DISPLAY } from '../lib/validate.js';
import { CAPTION_ANIMATIONS, ANIMATION_INFO, DEFAULT_CAPTION_STYLE } from '../lib/captions.js';
import { LAYOUTS, LAYOUT_INFO, AUTO_LAYOUT_INFO } from '../lib/layout.js';
import { TRANSITION_TYPES, TRANSITION_INFO, MIN_TRANSITION, MAX_TRANSITION } from '../lib/timeline.js';

const router = Router();

router.get('/health', asyncHandler(async (_req, res) => {
  const [redis, ffmpeg, ai] = await Promise.all([pingRedis(), ffmpegCapabilities(), aiHealth()]);
  const mongo = dbState();
  const ok = mongo === 'connected' && redis && ffmpeg.available;
  res.status(ok ? 200 : 503).json({
    ok,
    services: { mongo, redis: redis ? 'connected' : 'unreachable', ffmpeg, aiService: ai },
    uptime: Math.round(process.uptime()),
  });
}));

router.get('/capabilities', asyncHandler(async (_req, res) => {
  const [ffmpeg, ai] = await Promise.all([ffmpegCapabilities(), aiHealth()]);
  res.json({
    aspectRatios: ASPECT_RATIOS,
    languageModes: LANGUAGE_MODES,
    transcriptDisplay: TRANSCRIPT_DISPLAY,
    resolutions: RESOLUTIONS,
    formats: ffmpeg.formats,
    captionsSupported: ffmpeg.subtitles,
    captionAnimations: CAPTION_ANIMATIONS.map((id) => ({ id, ...ANIMATION_INFO[id] })),
    defaultCaptionStyle: DEFAULT_CAPTION_STYLE,
    layouts: [{ id: 'auto', ...AUTO_LAYOUT_INFO }, ...LAYOUTS.map((id) => ({ id, ...LAYOUT_INFO[id] }))],
    faceDetection: Boolean(ai.available && ai.face_detection),
    smartFraming: Boolean(ai.available && ai.face_detection),
    transitions: TRANSITION_TYPES.map((id) => ({ id, ...TRANSITION_INFO[id], min: MIN_TRANSITION, max: MAX_TRANSITION })),
    timeline: { assetTypes: ['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac', 'mp4', 'mov', 'webm', 'mkv'], fps: 30 },
    maxUploadMb: config.MAX_UPLOAD_MB,
    maxSourceMinutes: Math.round(config.MAX_SOURCE_DURATION_SEC / 60),
    highlightStrategies: listStrategies(),
    llmProvider: config.HIGHLIGHT_LLM_PROVIDER,
    aiService: ai,
    urlImport: { supported: true, note: 'Direct links to video files only; platform pages are not supported.' },
  });
}));

export default router;
