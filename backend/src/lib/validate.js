import mongoose from 'mongoose';
import { z } from 'zod';
import { badRequest } from './errors.js';
import { CAPTION_ANIMATIONS, DEFAULT_CAPTION_STYLE } from './captions.js';
import { TRANSITION_TYPES, MIN_TRANSITION, MAX_TRANSITION, OVERLAY_EFFECTS, MAX_OVERLAY_EFFECT } from './timeline.js';
import { CAPTION_ALIGNS, ENTER_EFFECTS, EXIT_EFFECTS } from '../../../shared/captions/style.js';
import { GRADE_IDS, OPENINGS, ENDINGS, EFFECT_SLIDERS } from '../../../shared/themes/effects.js';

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
export const RESOLUTIONS = ['source', '480p', '720p', '1080p', '2160p'];
export const FORMATS = ['mp4', 'webm'];
export const CAPTION_POSITIONS = ['bottom', 'center', 'top'];
export const LAYOUTS = ['fill', 'split', 'three', 'screenshare', 'fit'];
/** What a project or clip may ask for: a fixed layout, or 'auto' (smart framing picks one per shot). */
export const LAYOUT_CHOICES = ['auto', ...LAYOUTS];
export { CAPTION_ANIMATIONS };

const hexColour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const fontName = z.string().trim().min(1).max(60).regex(/^[\p{L}\p{N} _-]+$/u, 'Invalid font name');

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
  fontSize: z.number().int().min(12).max(200).default(DEFAULT_CAPTION_STYLE.fontSize),
  position: z.enum(CAPTION_POSITIONS).default('bottom'),
  background: z.boolean().default(true),
  outline: z.boolean().default(true),
  fontColor: hexColour.default('#FFFFFF'),
  bold: z.boolean().default(true),
  animation: z.enum(CAPTION_ANIMATIONS).default(DEFAULT_CAPTION_STYLE.animation),
  highlightColor: hexColour.default(DEFAULT_CAPTION_STYLE.highlightColor),
  uppercase: z.boolean().optional(),
  maxWordsPerLine: z.number().int().min(1).max(8).default(DEFAULT_CAPTION_STYLE.maxWordsPerLine),
  /** Font family installed on the server (GET /meta/fonts lists them); the server default when left out. */
  font: fontName.nullable().optional(),
  /* ---- caption design system: every field is optional, and null means "not set" (the look's own default) ---- */
  /** Font for the emphasised word of a line (keyword emphasis, kinetic, magazine). */
  accentFont: fontName.nullable().optional(),
  italic: z.boolean().nullable().optional(),
  align: z.enum(CAPTION_ALIGNS).nullable().optional(),
  /** Space between letters, in em (0.1 = a tenth of the font size). */
  letterSpacing: z.number().min(-0.1).max(0.6).nullable().optional(),
  /** Line height as a multiple of the font size. */
  lineSpacing: z.number().min(0.8).max(2.2).nullable().optional(),
  /** Drop shadow distance, as a fraction of the font size. */
  shadow: z.number().min(0).max(0.3).nullable().optional(),
  /** Outline thickness, as a fraction of the font size (the `outline` switch turns it on and off). */
  outlineWidth: z.number().min(0).max(0.3).nullable().optional(),
  outlineColor: hexColour.nullable().optional(),
  backgroundColor: hexColour.nullable().optional(),
  backgroundOpacity: z.number().min(0).max(1).nullable().optional(),
  /** Corner radius of the background box: 0 square, 1 fully round. */
  borderRadius: z.number().min(0).max(1).nullable().optional(),
  /** Free vertical place of the captions (0 top, 1 bottom); wins over `position`. */
  positionY: z.number().min(0).max(1).nullable().optional(),
  /** Keep captions out of the parts Instagram's interface covers on a tall video. */
  safeZones: z.boolean().nullable().optional(),
  /** Move centred captions off the band where the face is. */
  avoidFaces: z.boolean().nullable().optional(),
  /** Animation speed: 2 = twice as fast. */
  speed: z.number().min(0.4).max(3).nullable().optional(),
  enter: z.enum(ENTER_EFFECTS).nullable().optional(),
  exit: z.enum(EXIT_EFFECTS).nullable().optional(),
  gradient: z.boolean().nullable().optional(),
  gradientColor: hexColour.nullable().optional(),
  /** 'behind': headline lines go under the picture card of a card scene. */
  depth: z.enum(['front', 'behind']).nullable().optional(),
});

const unit = z.number().min(0).max(1);
/** A reel theme as stored on a clip or timeline: picture effects, the scene, the transition for joins and the look of titles (see shared/themes). */
export const themeSchema = z.object({
  id: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9:_-]+$/),
  name: z.string().trim().max(80).optional(),
  effects: z.object({
    grade: z.enum(GRADE_IDS), gradeAmount: z.number().min(0).max(1.5),
    ...Object.fromEntries(EFFECT_SLIDERS.map(([k]) => [k, unit])),
    leakColor: hexColour, duotone: z.boolean(), duotoneDark: hexColour, duotoneLight: hexColour,
    opening: z.enum(OPENINGS), ending: z.enum(ENDINGS),
  }).partial().default({}),
  scene: z.object({ type: z.enum(['full', 'card']), background: hexColour, cardScale: z.number().min(0.4).max(1), cardY: z.number().min(0.2).max(0.8), radius: z.number().min(0).max(0.25) }).partial().default({}),
  transition: z.object({ type: z.enum(TRANSITION_TYPES), duration: z.number().min(MIN_TRANSITION).max(MAX_TRANSITION) }).partial().optional(),
  title: z.object({ font: fontName.nullable(), color: hexColour, background: z.boolean(), bgColor: hexColour, bold: z.boolean(), size: z.number().min(0.01).max(0.4), y: unit, inEffect: z.enum(OVERLAY_EFFECTS), outEffect: z.enum(OVERLAY_EFFECTS), uppercase: z.boolean() }).partial().optional(),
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
  /** The reel theme on this clip; null = none (the plain picture). */
  theme: themeSchema.nullable().optional(),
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
  /** How the overlay appears / disappears (see OVERLAY_EFFECTS) and for how many seconds. */
  inEffect: z.enum(OVERLAY_EFFECTS).default('none'),
  inDuration: z.number().min(0).max(MAX_OVERLAY_EFFECT).default(0.5),
  outEffect: z.enum(OVERLAY_EFFECTS).default('none'),
  outDuration: z.number().min(0).max(MAX_OVERLAY_EFFECT).default(0.5),
  label: z.string().max(140).optional(),
}).refine(range, { message: 'out must be after in' });

/** A title / text shown on a video item: `at` is the offset from the item's start, `out - in` how long it shows, `x` / `y` its centre (fractions of the frame), `size` the font size as a fraction of the frame height. */
export const clipTextSchema = z.object({
  id: itemId,
  text: z.string().min(1).max(300),
  at: z.number().min(0).default(0),
  in: z.number().min(0).default(0),
  out: z.number().min(0),
  x: z.number().min(0).max(1).default(0.5),
  y: z.number().min(0).max(1).default(0.2),
  size: z.number().min(0.01).max(0.4).default(0.06),
  color: hexColour.default('#FFFFFF'),
  background: z.boolean().default(true),
  bgColor: hexColour.default('#000000'),
  bold: z.boolean().default(true),
  font: fontName.nullable().optional(),
  inEffect: z.enum(OVERLAY_EFFECTS).default('none'),
  inDuration: z.number().min(0).max(MAX_OVERLAY_EFFECT).default(0.5),
  outEffect: z.enum(OVERLAY_EFFECTS).default('none'),
  outDuration: z.number().min(0).max(MAX_OVERLAY_EFFECT).default(0.5),
}).refine(range, { message: 'out must be after in' });

/** A punch-in zoom on a video item: the picture eases in by `amount` (0.15 = 15% closer) and back out. */
export const clipZoomSchema = z.object({
  id: itemId,
  at: z.number().min(0).default(0),
  in: z.number().min(0).default(0),
  out: z.number().min(0),
  amount: z.number().min(0.02).max(1).default(0.15),
}).refine(range, { message: 'out must be after in' });

/** A range removed from a video item (a pause that was cut out), in the seconds of the item's own file. */
export const cutSchema = z.object({ start: z.number().min(0), end: z.number().min(0) }).refine((c) => c.end > c.start, { message: 'A cut must end after it starts' });

export const progressBarSchema = z.object({
  enabled: z.boolean().default(false),
  color: hexColour.default('#FFD400'),
  position: z.enum(['top', 'bottom']).default('bottom'),
  height: z.number().min(0.004).max(0.05).default(0.004),
});

/** Studio look: a colour grade, sharpening and a soft light on the person (the frame edges go darker). */
export const lookSchema = z.object({
  enabled: z.boolean().default(false),
  /** Strength of the grade and sharpening, 0..1. */
  amount: z.number().min(0).max(1).default(0.6),
  /** Strength of the light on the person, 0..1. */
  faceLight: z.number().min(0).max(1).default(0.6),
  /** Centre of the light, as a fraction of the frame. */
  lightX: z.number().min(0).max(1).default(0.5),
  lightY: z.number().min(0).max(1).default(0.36),
});

export const audioFxSchema = z.object({
  /** Music turns itself down while someone speaks. */
  ducking: z.boolean().default(false),
  duckAmount: z.number().min(0).max(1).default(0.6),
  /** Even loudness (-14 LUFS) on the finished audio. */
  normalize: z.boolean().default(false),
  /** Hiss / hum reduction on the spoken audio. */
  denoise: z.boolean().default(false),
});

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
  texts: z.array(clipTextSchema).max(30).default([]),
  zooms: z.array(clipZoomSchema).max(80).default([]),
  cuts: z.array(cutSchema).max(300).default([]),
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
  progressBar: progressBarSchema,
  audioFx: audioFxSchema,
  look: lookSchema,
  theme: themeSchema.nullable(),
});
