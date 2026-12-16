import mongoose from 'mongoose';
import { z } from 'zod';
import { badRequest } from './errors.js';
import { CAPTION_ANIMATIONS, DEFAULT_CAPTION_STYLE } from './captions.js';
import { TRANSITION_TYPES, MIN_TRANSITION, MAX_TRANSITION } from './timeline.js';

/** Express middleware: validates req[source] with a zod schema and replaces it with parsed data. */
export const validate = (schema, source = 'body') => (req, _res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) return next(result.error);
  req[source] = result.data;
  next();
};

export const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid id' });

export function assertObjectId(id, label = 'id') {
  if (!mongoose.isValidObjectId(id)) throw badRequest(`Invalid ${label}`);
  return id;
}

export const ASPECT_RATIOS = ['9:16', '16:9', '1:1', '4:5', 'source'];
export const LANGUAGE_MODES = ['auto', 'hi', 'hinglish', 'en'];
export const TRANSCRIPT_DISPLAY = ['auto', 'original', 'romanized'];
export const RESOLUTIONS = ['source', '480p', '720p', '1080p'];
export const FORMATS = ['mp4', 'webm'];
export const CAPTION_POSITIONS = ['bottom', 'center', 'top'];
export const LAYOUTS = ['fill', 'split', 'three', 'screenshare', 'fit'];
/** What a project or clip may ask for: a fixed layout, or 'auto' (smart framing picks one per shot). */
export const LAYOUT_CHOICES = ['auto', ...LAYOUTS];
export { CAPTION_ANIMATIONS };

const hexColour = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const processingSettingsBase = z.object({
  languageMode: z.enum(LANGUAGE_MODES).default('auto'),
  targetDuration: z.number().min(10).max(180).default(45),
  minDuration: z.number().min(5).max(170).default(20),
  maxDuration: z.number().min(10).max(180).default(75),
  clipCount: z.number().int().min(1).max(20).default(5),
  aspectRatio: z.enum(ASPECT_RATIOS).default('9:16'),
  layout: z.enum(LAYOUT_CHOICES).default('auto'),
  captionsEnabled: z.boolean().default(true),
  transcriptDisplay: z.enum(TRANSCRIPT_DISPLAY).default('auto'),
});

export const processingSettingsSchema = processingSettingsBase.refine(
  (s) => s.minDuration <= s.targetDuration && s.targetDuration <= s.maxDuration,
  { message: 'minDuration <= targetDuration <= maxDuration is required' },
);

/** Partial settings patch (no cross-field check; the merge step re-validates). */
export const processingSettingsPatch = processingSettingsBase.partial();

export const captionStyleSchema = z.object({
  fontSize: z.number().int().min(12).max(120).default(DEFAULT_CAPTION_STYLE.fontSize),
  position: z.enum(CAPTION_POSITIONS).default('bottom'),
  background: z.boolean().default(true),
  outline: z.boolean().default(true),
  fontColor: hexColour.default('#FFFFFF'),
  bold: z.boolean().default(true),
  animation: z.enum(CAPTION_ANIMATIONS).default(DEFAULT_CAPTION_STYLE.animation),
  highlightColor: hexColour.default(DEFAULT_CAPTION_STYLE.highlightColor),
  uppercase: z.boolean().optional(),
  maxWordsPerLine: z.number().int().min(1).max(8).default(DEFAULT_CAPTION_STYLE.maxWordsPerLine),
});

export const editorSettingsSchema = z.object({
  aspectRatio: z.enum(ASPECT_RATIOS).default('9:16'),
  focusX: z.number().min(0).max(1).default(0.5),
  focusY: z.number().min(0).max(1).default(0.5),
  captionsEnabled: z.boolean().default(true),
  captionStyle: captionStyleSchema.default({}),
  audioEnabled: z.boolean().default(true),
  volume: z.number().min(0).max(2).default(1),
  resolution: z.enum(RESOLUTIONS).default('720p'),
  format: z.enum(FORMATS).default('mp4'),
});

export const wordSchema = z.object({
  start: z.number().min(0),
  end: z.number().min(0),
  text: z.string().max(100),
});

export const captionSegmentSchema = z.object({
  start: z.number().min(0),
  end: z.number().min(0),
  text: z.string().max(1000),
  words: z.array(wordSchema).max(300).optional(),
}).refine((c) => c.end > c.start, { message: 'Caption end must be after start' });

/** A region of the source frame in normalised coordinates (0..1). */
export const regionSchema = z.object({
  cx: z.number().min(0).max(1),
  cy: z.number().min(0).max(1),
  w: z.number().min(0.01).max(1),
  h: z.number().min(0.01).max(1),
});

/** One shot of the clip with its own layout; set by smart framing or by hand in the editor. */
export const framingSegmentSchema = z.object({
  start: z.number().min(0),
  end: z.number().min(0),
  layout: z.enum(LAYOUTS),
  regions: z.array(regionSchema).max(3).optional(),
  manual: z.boolean().optional(),
});

export const framingSchema = z.object({
  layout: z.enum(LAYOUT_CHOICES),
  regions: z.array(regionSchema).max(3).optional(),
  manual: z.boolean().optional(),
  /** Per-shot overrides: segments are matched to the clip's existing ones by start/end. */
  segments: z.array(framingSegmentSchema).max(300).optional(),
});

/* ---------- Timeline (composition) ---------- */
const itemId = z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/);
const oid = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');
const range = (o) => o.out > o.in;

/** Overlay attached to a video item: `at` is the offset from the item's start. */
export const clipOverlaySchema = z.object({
  id: itemId,
  asset: oid,
  at: z.number().min(0).default(0),
  in: z.number().min(0),
  out: z.number().min(0),
  box: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.05).max(1), h: z.number().min(0.05).max(1) }).default({ x: 0, y: 0, w: 1, h: 1 }),
  opacity: z.number().min(0).max(1).default(1),
  volume: z.number().min(0).max(3).default(1),
  muted: z.boolean().default(true),
  hideCaptions: z.boolean().default(false),
  label: z.string().max(140).optional(),
}).refine(range, { message: 'out must be after in' });

/** Music / sound effect attached to a video item. */
export const clipAudioSchema = z.object({
  id: itemId,
  asset: oid,
  at: z.number().min(0).default(0),
  in: z.number().min(0),
  out: z.number().min(0),
  volume: z.number().min(0).max(3).default(1),
  fadeIn: z.number().min(0).max(30).default(0),
  fadeOut: z.number().min(0).max(30).default(0),
  muted: z.boolean().default(false),
  label: z.string().max(140).optional(),
}).refine(range, { message: 'out must be after in' });

export const videoItemSchema = z.object({
  id: itemId,
  kind: z.enum(['clip', 'asset', 'source']),
  clip: oid.nullable().optional(),
  asset: oid.nullable().optional(),
  in: z.number().min(0),
  out: z.number().min(0),
  layout: z.enum([...LAYOUTS, 'inherit']).default('inherit'),
  regions: z.array(regionSchema).max(3).default([]),
  volume: z.number().min(0).max(3).default(1),
  muted: z.boolean().default(false),
  label: z.string().max(140).optional(),
  overlays: z.array(clipOverlaySchema).max(20).default([]),
  music: z.array(clipAudioSchema).max(20).default([]),
  sfx: z.array(clipAudioSchema).max(50).default([]),
}).refine(range, { message: 'out must be after in' });

/** Legacy separate-track overlay (still accepted; moved onto a video item on the next load). */
export const overlayItemSchema = z.object({
  id: itemId,
  asset: oid,
  start: z.number().min(0),
  in: z.number().min(0),
  out: z.number().min(0),
  box: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.05).max(1), h: z.number().min(0.05).max(1) }).default({ x: 0, y: 0, w: 1, h: 1 }),
  opacity: z.number().min(0).max(1).default(1),
  volume: z.number().min(0).max(3).default(1),
  muted: z.boolean().default(true),
  hideCaptions: z.boolean().default(false),
  label: z.string().max(140).optional(),
}).refine(range, { message: 'out must be after in' });

export const audioItemSchema = z.object({
  id: itemId,
  asset: oid,
  start: z.number().min(0),
  in: z.number().min(0),
  out: z.number().min(0),
  volume: z.number().min(0).max(3).default(1),
  fadeIn: z.number().min(0).max(30).default(0),
  fadeOut: z.number().min(0).max(30).default(0),
  muted: z.boolean().default(false),
  label: z.string().max(140).optional(),
}).refine(range, { message: 'out must be after in' });

export const audioTrackSchema = z.object({
  id: itemId,
  name: z.string().max(60).default('Music'),
  items: z.array(audioItemSchema).max(200).default([]),
});

export const transitionSchema = z.object({
  afterItemId: itemId,
  type: z.enum(TRANSITION_TYPES),
  duration: z.number().min(MIN_TRANSITION).max(MAX_TRANSITION).default(0.5),
});

export const compositionSchema = z.object({
  title: z.string().trim().min(1).max(140),
  aspectRatio: z.enum(ASPECT_RATIOS),
  resolution: z.enum(RESOLUTIONS),
  format: z.enum(FORMATS),
  captionsEnabled: z.boolean(),
  captionStyle: captionStyleSchema.partial(),
  video: z.array(videoItemSchema).max(200),
  overlays: z.array(overlayItemSchema).max(50),
  audio: z.array(audioTrackSchema).max(8),
  transitions: z.array(transitionSchema).max(200),
  fadeIn: z.number().min(0).max(10),
  fadeOut: z.number().min(0).max(10),
});
