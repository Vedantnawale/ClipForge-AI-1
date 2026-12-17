import mongoose from 'mongoose';

/** A media file the user added to a project for the timeline: music, sound effects, extra video clips or still images (logos, stickers; `duration` 0). */
const assetSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    project: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    kind: { type: String, enum: ['audio', 'video', 'image'], required: true },
    name: { type: String, required: true, maxlength: 200 },
    storageKey: { type: String, required: true },
    mimeType: { type: String },
    container: { type: String },
    duration: { type: Number, default: 0 },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    hasAudio: { type: Boolean, default: false },
    sizeBytes: { type: Number, default: 0 },
  },
  { timestamps: true },
);

assetSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    project: this.project.toString(),
    kind: this.kind,
    name: this.name,
    mimeType: this.mimeType,
    duration: this.duration,
    width: this.width,
    height: this.height,
    hasAudio: this.hasAudio,
    sizeBytes: this.sizeBytes,
    streamUrl: `/api/v1/assets/${this._id}/stream`,
    createdAt: this.createdAt,
  };
};

export const Asset = mongoose.model('Asset', assetSchema);
