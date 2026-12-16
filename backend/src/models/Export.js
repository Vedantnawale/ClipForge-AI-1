import mongoose from 'mongoose';

export const EXPORT_STATUSES = ['queued', 'processing', 'completed', 'failed', 'cancelled'];

const exportSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    project: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clip: { type: mongoose.Schema.Types.ObjectId, ref: 'Clip', index: true },
    /** Set instead of `clip` for timeline (composition) exports. */
    composition: { type: mongoose.Schema.Types.ObjectId, ref: 'Composition', index: true },
    job: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcessingJob' },
    batchId: { type: String, index: true },
    status: { type: String, enum: EXPORT_STATUSES, default: 'queued', index: true },
    progress: { type: Number, default: 0 },
    clipTitle: { type: String },
    settings: { type: mongoose.Schema.Types.Mixed }, // snapshot of editor + range used for the render
    storageKey: { type: String },
    fileName: { type: String },
    sizeBytes: { type: Number, default: 0 },
    width: { type: Number },
    height: { type: Number },
    duration: { type: Number },
    error: { type: String, maxlength: 1000 },
    attempts: { type: Number, default: 0 },
    startedAt: { type: Date },
    finishedAt: { type: Date },
  },
  { timestamps: true },
);

exportSchema.index({ owner: 1, createdAt: -1 });

exportSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    project: this.project.toString(),
    clip: this.clip ? this.clip.toString() : null,
    composition: this.composition ? this.composition.toString() : null,
    job: this.job ? this.job.toString() : null,
    batchId: this.batchId || null,
    status: this.status,
    progress: this.progress,
    clipTitle: this.clipTitle,
    settings: this.settings,
    fileName: this.fileName,
    sizeBytes: this.sizeBytes,
    width: this.width,
    height: this.height,
    duration: this.duration,
    error: this.error || null,
    attempts: this.attempts,
    downloadUrl: this.status === 'completed' ? `/api/v1/exports/${this._id}/download` : null,
    startedAt: this.startedAt,
    finishedAt: this.finishedAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Export = mongoose.model('Export', exportSchema);
