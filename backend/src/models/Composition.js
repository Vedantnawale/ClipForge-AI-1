import mongoose from 'mongoose';
import { ASPECT_RATIOS, FORMATS, RESOLUTIONS, LAYOUTS } from '../lib/validate.js';
import { TRANSITION_TYPES } from '../lib/timeline.js';
import { DEFAULT_CAPTION_STYLE } from '../lib/captions.js';
import { captionDesignFields } from './captionStyleFields.js';

/**
 * A timeline edit: an ordered video track (clips of the project, extra video
 * assets or ranges of the source), transitions between video items and fades.
 * Every video item carries its own overlays, music and sound effects, with
 * times relative to the item (`at` = offset from the item's start), so they
 * move, trim and split with it. The top-level `overlays` / `audio` fields are
 * the old separate tracks: they are migrated onto the items when a timeline is
 * loaded and stay empty afterwards. Rendered with the same FFmpeg helpers and
 * queue as clip exports.
 */
const regionSchema = new mongoose.Schema({ cx: Number, cy: Number, w: Number, h: Number }, { _id: false });

/** Picture-in-picture video attached to a video item. */
const clipOverlaySchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    asset: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', required: true },
    /** Offset from the start of the owning video item (seconds). */
    at: { type: Number, default: 0 },
    in: { type: Number, required: true },
    out: { type: Number, required: true },
    box: { x: { type: Number, default: 0 }, y: { type: Number, default: 0 }, w: { type: Number, default: 1 }, h: { type: Number, default: 1 } },
    opacity: { type: Number, default: 1 },
    volume: { type: Number, default: 1 },
    muted: { type: Boolean, default: true },
    /** Hide the burned-in captions while this overlay is on screen. */
    hideCaptions: { type: Boolean, default: false },
    /** How it appears / disappears: none | fade | zoom | left | right | top | bottom (lib/timeline.js OVERLAY_EFFECTS), and for how long. */
    inEffect: { type: String, default: 'none' },
    inDuration: { type: Number, default: 0.5 },
    outEffect: { type: String, default: 'none' },
    outDuration: { type: Number, default: 0.5 },
    label: { type: String, maxlength: 140 },
  },
  { _id: false },
);

/** Music or sound effect attached to a video item. */
const clipAudioSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    asset: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', required: true },
    at: { type: Number, default: 0 },
    in: { type: Number, required: true },
    out: { type: Number, required: true },
    volume: { type: Number, default: 1 },
    fadeIn: { type: Number, default: 0 },
    fadeOut: { type: Number, default: 0 },
    muted: { type: Boolean, default: false },
    label: { type: String, maxlength: 140 },
  },
  { _id: false },
);

/** Title / text overlay attached to a video item (see lib/captions.js buildTextEvents). */
const clipTextSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    text: { type: String, required: true, maxlength: 300 },
    at: { type: Number, default: 0 },
    in: { type: Number, default: 0 },
    out: { type: Number, required: true },
    x: { type: Number, default: 0.5 },
    y: { type: Number, default: 0.2 },
    size: { type: Number, default: 0.06 },
    color: { type: String, default: '#FFFFFF' },
    background: { type: Boolean, default: true },
    bgColor: { type: String, default: '#000000' },
    bold: { type: Boolean, default: true },
    font: { type: String },
    inEffect: { type: String, default: 'none' },
    inDuration: { type: Number, default: 0.5 },
    outEffect: { type: String, default: 'none' },
    outDuration: { type: Number, default: 0.5 },
  },
  { _id: false },
);

/** Punch-in zoom attached to a video item. */
const clipZoomSchema = new mongoose.Schema(
  { id: { type: String, required: true }, at: { type: Number, default: 0 }, in: { type: Number, default: 0 }, out: { type: Number, required: true }, amount: { type: Number, default: 0.15 } },
  { _id: false },
);

/** A removed range (cut-out pause), in the seconds of the item's own file. */
const cutSchema = new mongoose.Schema({ start: { type: Number, required: true }, end: { type: Number, required: true } }, { _id: false });

const videoItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: ['clip', 'asset', 'source'], required: true },
    clip: { type: mongoose.Schema.Types.ObjectId, ref: 'Clip' },
    asset: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset' },
    /** Range inside the item's own file (source seconds for clip/source items). */
    in: { type: Number, required: true },
    out: { type: Number, required: true },
    /** Framing for asset/source items ('clip' items use the clip's own framing unless overridden). */
    layout: { type: String, enum: [...LAYOUTS, 'inherit'], default: 'inherit' },
    regions: { type: [regionSchema], default: [] },
    volume: { type: Number, default: 1 },
    muted: { type: Boolean, default: false },
    label: { type: String, maxlength: 140 },
    overlays: { type: [clipOverlaySchema], default: [] },
    music: { type: [clipAudioSchema], default: [] },
    sfx: { type: [clipAudioSchema], default: [] },
    texts: { type: [clipTextSchema], default: [] },
    zooms: { type: [clipZoomSchema], default: [] },
    cuts: { type: [cutSchema], default: [] },
  },
  { _id: false },
);

/** Legacy: overlay on the old separate track (timeline-absolute `start`). Migrated on load. */
const overlaySchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    asset: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', required: true },
    start: { type: Number, required: true },
    in: { type: Number, required: true },
    out: { type: Number, required: true },
    box: { x: { type: Number, default: 0 }, y: { type: Number, default: 0 }, w: { type: Number, default: 1 }, h: { type: Number, default: 1 } },
    opacity: { type: Number, default: 1 },
    volume: { type: Number, default: 1 },
    muted: { type: Boolean, default: true },
    /** Hide the burned-in captions while this overlay is on screen. */
    hideCaptions: { type: Boolean, default: false },
    label: { type: String, maxlength: 140 },
  },
  { _id: false },
);

const audioItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    asset: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', required: true },
    start: { type: Number, required: true },
    in: { type: Number, required: true },
    out: { type: Number, required: true },
    volume: { type: Number, default: 1 },
    fadeIn: { type: Number, default: 0 },
    fadeOut: { type: Number, default: 0 },
    muted: { type: Boolean, default: false },
    label: { type: String, maxlength: 140 },
  },
  { _id: false },
);

/** Legacy: the old Music / Sound effects tracks. Migrated on load. */
const audioTrackSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    name: { type: String, default: 'Music', maxlength: 60 },
    items: { type: [audioItemSchema], default: [] },
  },
  { _id: false },
);

const transitionSchema = new mongoose.Schema(
  {
    afterItemId: { type: String, required: true },
    type: { type: String, enum: TRANSITION_TYPES, required: true },
    duration: { type: Number, default: 0.5 },
  },
  { _id: false },
);

const captionStyleSchema = new mongoose.Schema(
  {
    fontSize: { type: Number, default: DEFAULT_CAPTION_STYLE.fontSize },
    position: { type: String, default: 'bottom' },
    background: { type: Boolean, default: true },
    outline: { type: Boolean, default: true },
    fontColor: { type: String, default: '#FFFFFF' },
    bold: { type: Boolean, default: true },
    animation: { type: String, default: DEFAULT_CAPTION_STYLE.animation },
    highlightColor: { type: String, default: DEFAULT_CAPTION_STYLE.highlightColor },
    uppercase: { type: Boolean },
    maxWordsPerLine: { type: Number, default: DEFAULT_CAPTION_STYLE.maxWordsPerLine },
    font: { type: String },
    ...captionDesignFields,
  },
  { _id: false },
);

const previewSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['none', 'queued', 'rendering', 'ready', 'failed', 'stale'], default: 'none' },
    storageKey: { type: String },
    error: { type: String },
    renderedAt: { type: Date },
    /** Composition version the preview was rendered from; a newer version marks it stale. */
    version: { type: Number },
  },
  { _id: false },
);

const compositionSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    project: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    /** Set when the timeline belongs to one clip (edited inside the clip editor); null for project-level timelines. */
    clip: { type: mongoose.Schema.Types.ObjectId, ref: 'Clip', default: null, index: true },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    aspectRatio: { type: String, enum: ASPECT_RATIOS, default: '9:16' },
    resolution: { type: String, enum: RESOLUTIONS, default: '720p' },
    format: { type: String, enum: FORMATS, default: 'mp4' },
    captionsEnabled: { type: Boolean, default: true },
    captionStyle: { type: captionStyleSchema, default: () => ({}) },
    /** The reel theme (see the clip model); a clip's own timeline copies it from the clip. */
    theme: { type: mongoose.Schema.Types.Mixed, default: null },
    video: { type: [videoItemSchema], default: [] },
    overlays: { type: [overlaySchema], default: [] },
    audio: { type: [audioTrackSchema], default: [] },
    transitions: { type: [transitionSchema], default: [] },
    fadeIn: { type: Number, default: 0 },
    fadeOut: { type: Number, default: 0 },
    /** A bar that fills across the frame as the video plays. */
    // on by default for a clip's own timeline (thin yellow bar at the bottom); off for a multi-clip timeline
    progressBar: { enabled: { type: Boolean, default() { return Boolean(this.clip); } }, color: { type: String, default: '#FFD400' }, position: { type: String, enum: ['top', 'bottom'], default: 'bottom' }, height: { type: Number, default: 0.004 } },
    /** Studio look on export: colour grade, sharpening and a soft light on the person. */
    look: { enabled: { type: Boolean, default: false }, amount: { type: Number, default: 0.6 }, faceLight: { type: Number, default: 0.6 }, lightX: { type: Number, default: 0.5 }, lightY: { type: Number, default: 0.36 } },
    /** Audio clean-up on export: music ducks under the voice, even loudness, hiss reduction. */
    audioFx: { ducking: { type: Boolean, default: false }, duckAmount: { type: Number, default: 0.6 }, normalize: { type: Boolean, default: false }, denoise: { type: Boolean, default: false } },
    /** Incremented on every change; previews and exports record the version they rendered. */
    version: { type: Number, default: 1 },
    preview: { type: previewSchema, default: () => ({}) },
  },
  { timestamps: true },
);

compositionSchema.index({ project: 1, updatedAt: -1 });

compositionSchema.methods.toPublic = function toPublic() {
  const o = this.toObject({ flattenMaps: true });
  const preview = this.preview || {};
  return {
    id: this._id.toString(),
    project: this.project.toString(),
    clip: this.clip ? this.clip.toString() : null,
    title: this.title,
    aspectRatio: this.aspectRatio,
    resolution: this.resolution,
    format: this.format,
    captionsEnabled: this.captionsEnabled,
    captionStyle: o.captionStyle,
    theme: o.theme || null,
    video: o.video.map((v) => ({
      ...v, clip: v.clip ? String(v.clip) : null, asset: v.asset ? String(v.asset) : null,
      overlays: (v.overlays || []).map((x) => ({ ...x, asset: String(x.asset) })),
      music: (v.music || []).map((x) => ({ ...x, asset: String(x.asset) })),
      sfx: (v.sfx || []).map((x) => ({ ...x, asset: String(x.asset) })),
    })),
    overlays: o.overlays.map((v) => ({ ...v, asset: String(v.asset) })),
    audio: o.audio.map((t) => ({ ...t, items: t.items.map((v) => ({ ...v, asset: String(v.asset) })) })),
    transitions: o.transitions,
    fadeIn: this.fadeIn,
    fadeOut: this.fadeOut,
    progressBar: o.progressBar || { enabled: Boolean(o.clip), color: '#FFD400', position: 'bottom', height: 0.004 },
    audioFx: o.audioFx || { ducking: false, duckAmount: 0.6, normalize: false, denoise: false },
    look: o.look || { enabled: false, amount: 0.6, faceLight: 0.6, lightX: 0.5, lightY: 0.36 },
    version: this.version,
    preview: { status: preview.status === 'ready' && preview.version !== this.version ? 'stale' : preview.status || 'none', error: preview.error || null, renderedAt: preview.renderedAt || null, version: preview.version || null, ready: preview.status === 'ready' },
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Composition = mongoose.model('Composition', compositionSchema);
