import mongoose from 'mongoose';
import { ASPECT_RATIOS, LANGUAGE_MODES, LAYOUT_CHOICES, TRANSCRIPT_DISPLAY } from '../lib/validate.js';

export const PROJECT_STATUSES = ['draft', 'importing', 'ready', 'processing', 'completed', 'failed'];

const sourceSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['upload', 'url'], required: true },
    originalName: { type: String, maxlength: 255 },
    url: { type: String, maxlength: 2048 },
    storageKey: { type: String, required: true },
    thumbnailKey: { type: String },
    mimeType: { type: String },
    container: { type: String },
    sizeBytes: { type: Number, default: 0 },
    duration: { type: Number, default: 0 },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    fps: { type: Number, default: 0 },
    videoCodec: { type: String },
    audioCodec: { type: String },
    hasAudio: { type: Boolean, default: true },
    /** Light 720p copy for the editor only (services/proxyService.js); exports always read the original. */
    proxyKey: { type: String },
    proxyStatus: { type: String, enum: ['none', 'rendering', 'ready', 'failed'], default: 'none' },
    proxyError: { type: String, maxlength: 500 },
  },
  { _id: false },
);

const segmentSchema = new mongoose.Schema(
  {
    start: { type: Number, required: true },
    end: { type: Number, required: true },
    text: { type: String, required: true, maxlength: 2000 },
    language: { type: String },
    confidence: { type: Number },
    words: [{ _id: false, start: Number, end: Number, text: String }],
  },
  { _id: false },
);

const transcriptSchema = new mongoose.Schema(
  {
    language: { type: String },
    languageProbability: { type: Number },
    languageMode: { type: String, enum: LANGUAGE_MODES },
    engine: { type: String },
    model: { type: String },
    segments: { type: [segmentSchema], default: [] },
    wordCount: { type: Number, default: 0 },
    editedAt: { type: Date },
    createdAt: { type: Date },
  },
  { _id: false },
);

const processingSettingsSchema = new mongoose.Schema(
  {
    languageMode: { type: String, enum: LANGUAGE_MODES, default: 'auto' },
    targetDuration: { type: Number, default: 45 },
    minDuration: { type: Number, default: 20 },
    maxDuration: { type: Number, default: 75 },
    clipCount: { type: Number, default: 5 },
    aspectRatio: { type: String, enum: ASPECT_RATIOS, default: '9:16' },
    layout: { type: String, enum: LAYOUT_CHOICES, default: 'auto' },
    captionsEnabled: { type: Boolean, default: true },
    transcriptDisplay: { type: String, enum: TRANSCRIPT_DISPLAY, default: 'auto' },
  },
  { _id: false },
);

const analysisSchema = new mongoose.Schema(
  {
    method: { type: String }, // 'heuristic' | 'heuristic+llm'
    strategy: { type: String },
    candidateCount: { type: Number },
    silences: { type: Number },
    generatedAt: { type: Date },
    notes: { type: String },
  },
  { _id: false },
);

const projectSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true, minlength: 1, maxlength: 140 },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    status: { type: String, enum: PROJECT_STATUSES, default: 'draft', index: true },
    source: { type: sourceSchema },
    settings: { type: processingSettingsSchema, default: () => ({}) },
    transcript: { type: transcriptSchema },
    analysis: { type: analysisSchema },
    activeJob: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcessingJob' },
    lastError: { type: String, maxlength: 2000 },
    clipCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

projectSchema.index({ owner: 1, updatedAt: -1 });

projectSchema.methods.toSummary = function toSummary() {
  const s = this.source;
  return {
    id: this._id.toString(),
    title: this.title,
    description: this.description,
    status: this.status,
    settings: this.settings,
    clipCount: this.clipCount,
    lastError: this.lastError,
    activeJob: this.activeJob ? this.activeJob.toString() : null,
    hasTranscript: Boolean(this.transcript?.segments?.length),
    transcriptLanguage: this.transcript?.language || null,
    analysis: this.analysis || null,
    source: s
      ? {
          type: s.type,
          originalName: s.originalName,
          url: s.url,
          duration: s.duration,
          width: s.width,
          height: s.height,
          fps: s.fps,
          sizeBytes: s.sizeBytes,
          container: s.container,
          hasAudio: s.hasAudio,
          hasThumbnail: Boolean(s.thumbnailKey),
          proxyStatus: s.proxyStatus || 'none',
          proxyReady: s.proxyStatus === 'ready' && Boolean(s.proxyKey),
        }
      : null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Project = mongoose.model('Project', projectSchema);
