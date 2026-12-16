import mongoose from 'mongoose';

export const JOB_TYPES = ['import', 'analyze', 'regenerate', 'preview', 'export', 'composition-preview', 'composition-export'];
export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'];
export const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];

/** Allowed status transitions. */
export const TRANSITIONS = {
  queued: ['running', 'failed', 'cancelled'],
  running: ['completed', 'failed', 'cancelled', 'queued'], // queued = retry
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

const logSchema = new mongoose.Schema(
  { ts: { type: Date, default: Date.now }, level: { type: String, enum: ['info', 'warn', 'error'], default: 'info' }, message: { type: String, maxlength: 1000 } },
  { _id: false },
);

const jobSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    project: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    type: { type: String, enum: JOB_TYPES, required: true },
    status: { type: String, enum: JOB_STATUSES, default: 'queued', index: true },
    stage: { type: String, default: 'queued' },
    stageLabel: { type: String, default: 'Queued' },
    progress: { type: Number, min: 0, max: 100, default: 0 },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 1 },
    queueName: { type: String },
    queueJobId: { type: String },
    cancelRequested: { type: Boolean, default: false },
    error: {
      message: { type: String, maxlength: 1000 },
      code: { type: String },
      details: { type: String, maxlength: 4000 },
    },
    logs: { type: [logSchema], default: [] },
    payload: { type: mongoose.Schema.Types.Mixed },
    result: { type: mongoose.Schema.Types.Mixed },
    heartbeatAt: { type: Date },
    startedAt: { type: Date },
    finishedAt: { type: Date },
  },
  { timestamps: true },
);

jobSchema.index({ owner: 1, createdAt: -1 });
jobSchema.index({ project: 1, status: 1 });

jobSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    project: this.project.toString(),
    type: this.type,
    status: this.status,
    stage: this.stage,
    stageLabel: this.stageLabel,
    progress: this.progress,
    attempts: this.attempts,
    maxAttempts: this.maxAttempts,
    cancelRequested: this.cancelRequested,
    error: this.error?.message ? { message: this.error.message, code: this.error.code, details: this.error.details } : null,
    logs: this.logs.slice(-100),
    result: this.result || null,
    heartbeatAt: this.heartbeatAt,
    startedAt: this.startedAt,
    finishedAt: this.finishedAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const ProcessingJob = mongoose.model('ProcessingJob', jobSchema);
