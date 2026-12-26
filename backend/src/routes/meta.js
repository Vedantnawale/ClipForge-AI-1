import { Router } from 'express';
import { config } from '../config/env.js';
import { dbState } from '../config/db.js';
import { pingRedis } from '../config/redis.js';
import { ffmpegCapabilities, runProcess } from '../lib/ffmpeg.js';
import { aiHealth } from '../ai/transcription/client.js';
import { listStrategies } from '../ai/highlight/index.js';
import { asyncHandler } from '../lib/errors.js';
import { ASPECT_RATIOS, LANGUAGE_MODES, RESOLUTIONS, TRANSCRIPT_DISPLAY } from '../lib/validate.js';
import { CAPTION_ANIMATIONS, ANIMATION_INFO, DEFAULT_CAPTION_STYLE } from '../lib/captions.js';
import { LAYOUTS, LAYOUT_INFO, AUTO_LAYOUT_INFO } from '../lib/layout.js';
import { TRANSITION_TYPES, TRANSITION_INFO, MIN_TRANSITION, MAX_TRANSITION } from '../lib/timeline.js';

import { z } from 'zod';
import path from 'node:path';
import { BUNDLED_FONTS, fontFiles } from '../../../shared/fonts.js';
import { checkWords } from '../lib/spelling.js';

const router = Router();

/** Fonts the caption / title renderer can use: the ones from this list that are installed on the server (the configured default first). */
const FONT_CHOICES = ['DejaVu Sans', 'Ubuntu', 'Ubuntu Condensed', 'Liberation Sans', 'Liberation Sans Narrow', 'Nimbus Sans', 'FreeSans', 'Noto Sans', 'Roboto', 'Open Sans', 'Poppins', 'Montserrat', 'Lato', 'Anton', 'Bebas Neue', 'Oswald', 'DejaVu Serif', 'Liberation Serif', 'Lohit Devanagari', 'Noto Sans Devanagari', 'Samyak Devanagari'];
let fontCache;
async function installedFonts() {
  if (fontCache) return fontCache;
  let found = [];
  try {
    const { stdout } = await runProcess('fc-list', [':', 'family'], { timeoutMs: 10_000 });
    const families = new Set(stdout.split('\n').flatMap((l) => l.split(',')).map((f) => f.trim()).filter(Boolean));
    found = FONT_CHOICES.filter((f) => families.has(f));
  } catch { /* fontconfig missing: only the default is offered */ }
  // the bundled fonts are always there (libass reads them from the fonts folder), whatever the server has installed
  fontCache = [...new Set([config.CAPTION_FONT, ...BUNDLED_FONTS, ...found])];
  return fontCache;
}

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
  const [ffmpeg, ai, fonts] = await Promise.all([ffmpegCapabilities(), aiHealth(), installedFonts()]);
  res.json({
    fonts,
    defaultFont: config.CAPTION_FONT,
    bundledFonts: BUNDLED_FONTS,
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
    timeline: { assetTypes: ['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac', 'mp4', 'mov', 'webm', 'mkv', 'png', 'jpg', 'webp'], fps: 30 },
    maxUploadMb: config.MAX_UPLOAD_MB,
    maxSourceMinutes: Math.round(config.MAX_SOURCE_DURATION_SEC / 60),
    highlightStrategies: listStrategies(),
    llmProvider: config.HIGHLIGHT_LLM_PROVIDER,
    aiService: ai,
    urlImport: { supported: true, note: 'Direct links to video files only; platform pages are not supported.' },
  });
}));

/** A bundled font file, for the editor's @font-face (only the files listed in shared/fonts are served). */
const FONT_FILES = new Set(BUNDLED_FONTS.flatMap((f) => fontFiles(f).map((x) => x.file)));
router.get('/fonts/:file', (req, res, next) => {
  if (!FONT_FILES.has(req.params.file)) return next();
  res.set('Cache-Control', 'public, max-age=604800, immutable');
  return res.sendFile(path.join(config.fontsDir, req.params.file));
});

/** English words that sound like the caption words given (spelling help for romanized captions). */
const spellingBody = z.object({ words: z.array(z.string().max(60)).max(2000) });
router.post('/spelling', asyncHandler(async (req, res) => {
  const { words } = spellingBody.parse(req.body);
  res.json({ suggestions: checkWords(words) });
}));

export default router;
