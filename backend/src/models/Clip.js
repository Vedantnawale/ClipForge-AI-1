import mongoose from 'mongoose';
import { ASPECT_RATIOS, CAPTION_ANIMATIONS, CAPTION_POSITIONS, FORMATS, LAYOUTS, LAYOUT_CHOICES, RESOLUTIONS } from '../lib/validate.js';
import { DEFAULT_CAPTION_STYLE } from '../lib/captions.js';
import { captionDesignFields } from './captionStyleFields.js';

const wordSchema = new mongoose.Schema({ start: Number, end: Number, text: String }, { _id: false });

const captionSchema = new mongoose.Schema(
  {
    start: { type: Number, required: true },
    end: { type: Number, required: true },
    text: { type: String, required: true, maxlength: 1000 },
    /** Word timings (source timeline) when the transcript provided them. */
    words: { type: [wordSchema], default: undefined },
  },
  { _id: false },
);

const captionStyleSchema = new mongoose.Schema(
  {
    fontSize: { type: Number, default: DEFAULT_CAPTION_STYLE.fontSize },
    position: { type: String, enum: CAPTION_POSITIONS, default: 'bottom' },
    background: { type: Boolean, default: true },
    outline: { type: Boolean, default: true },
    fontColor: { type: String, default: '#FFFFFF' },
    bold: { type: Boolean, default: true },
    animation: { type: String, enum: CAPTION_ANIMATIONS, default: DEFAULT_CAPTION_STYLE.animation },
    highlightColor: { type: String, default: DEFAULT_CAPTION_STYLE.highlightColor },
    uppercase: { type: Boolean },
    maxWordsPerLine: { type: Number, default: DEFAULT_CAPTION_STYLE.maxWordsPerLine },
    font: { type: String },
    ...captionDesignFields,
  },
  { _id: false },
);

const editorSchema = new mongoose.Schema(
  {
    aspectRatio: { type: String, enum: ASPECT_RATIOS, default: '9:16' },
    focusX: { type: Number, default: 0.5 },
    focusY: { type: Number, default: 0.5 },
    captionsEnabled: { type: Boolean, default: true },
    captionStyle: { type: captionStyleSchema, default: () => ({}) },
    audioEnabled: { type: Boolean, default: true },
    volume: { type: Number, default: 1 },
    resolution: { type: String, enum: RESOLUTIONS, default: '720p' },
    format: { type: String, enum: FORMATS, default: 'mp4' },
    /** The reel theme (effects, scene, transition, title look), validated by lib/validate.js themeSchema; null = none. */
    theme: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false },
);

const regionSchema = new mongoose.Schema({ cx: Number, cy: Number, w: Number, h: Number }, { _id: false });

/**
 * One shot (between two camera cuts) with its own layout. `tracks[i]` is the
 * keyframe path [{t,cx,cy}] of regions[i] in source seconds, so the crop can
 * follow the person; empty when the person does not move.
 */
const framingSegmentSchema = new mongoose.Schema(
  {
    start: { type: Number, required: true },
    end: { type: Number, required: true },
    layout: { type: String, enum: LAYOUTS, default: 'fill' },
    regions: { type: [regionSchema], default: [] },
    tracks: { type: [[{ t: Number, cx: Number, cy: Number, _id: false }]], default: [] },
    manual: { type: Boolean, default: false },
    note: { type: String, maxlength: 200 },
    facesFound: { type: Number, default: 0 },
    screen: { type: Number, default: 0 },
  },
  { _id: false },
);

/**
 * How the clip is framed for vertical output. `layout` is the preference
 * ('auto' or a fixed layout); `segments` is what smart framing decided per shot
 * (empty when detection has not run or the AI service lacks it, in which case
 * the clip-level `regions` and layout are used for the whole clip).
 */
const framingSchema = new mongoose.Schema(
  {
    layout: { type: String, enum: LAYOUT_CHOICES, default: 'auto' },
    regions: { type: [regionSchema], default: [] },
    segments: { type: [framingSegmentSchema], default: [] },
    /** true once the user moved regions by hand; automatic re-detection then leaves them alone. */
    manual: { type: Boolean, default: false },
    detectedAt: { type: Date },
    facesFound: { type: Number, default: 0 },
    note: { type: String, maxlength: 300 },
  },
  { _id: false },
);

const previewSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['none', 'queued', 'rendering', 'ready', 'failed'], default: 'none' },
    storageKey: { type: String },
    error: { type: String },
    renderedAt: { type: Date },
  },
  { _id: false },
);

const clipSchema = new mongoose.Schema(
  {
    project: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    index: { type: Number, default: 0 },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    start: { type: Number, required: true, min: 0 },
    end: { type: Number, required: true, min: 0 },
    score: { type: Number, default: 0 },
    reason: { type: String, maxlength: 500 },
    excerpt: { type: String, maxlength: 2000 },
    /** Captions on the SOURCE timeline (absolute seconds). */
    captions: { type: [captionSchema], default: [] },
    editor: { type: editorSchema, default: () => ({}) },
    framing: { type: framingSchema, default: () => ({}) },
    preview: { type: previewSchema, default: () => ({}) },
    origin: { type: String, enum: ['ai', 'manual'], default: 'ai' },
    generation: { type: Number, default: 1 },
  },
  { timestamps: true },
);

clipSchema.index({ project: 1, index: 1 });

clipSchema.virtual('duration').get(function duration() {
  return Math.round((this.end - this.start) * 1000) / 1000;
});

clipSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    project: this.project.toString(),
    index: this.index,
    title: this.title,
    start: this.start,
    end: this.end,
    duration: this.duration,
    score: this.score,
    reason: this.reason,
    excerpt: this.excerpt,
    captions: this.captions,
    editor: this.editor,
    framing: this.framing || { layout: 'auto', regions: [], segments: [] },
    preview: { status: this.preview?.status || 'none', error: this.preview?.error || null, ready: this.preview?.status === 'ready', renderedAt: this.preview?.renderedAt || null },
    origin: this.origin,
    generation: this.generation,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Clip = mongoose.model('Clip', clipSchema);
