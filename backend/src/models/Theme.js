import mongoose from 'mongoose';

/**
 * A reel theme a user saved from a clip: the caption design plus the theme
 * settings (effects, scene, transition, title look). Reusable on any clip of
 * any project of that user. Both parts are validated by lib/validate.js.
 */
const themeSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    caption: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    theme: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  },
  { timestamps: true },
);

themeSchema.methods.toPublic = function toPublic() {
  return { id: `custom:${this._id.toString()}`, key: this._id.toString(), name: this.name, caption: this.caption || {}, theme: this.theme || {}, createdAt: this.createdAt, updatedAt: this.updatedAt };
};

export const Theme = mongoose.model('Theme', themeSchema);
