import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { ASPECT_RATIOS, LANGUAGE_MODES, TRANSCRIPT_DISPLAY } from '../lib/validate.js';

const preferencesSchema = new mongoose.Schema(
  {
    languageMode: { type: String, enum: LANGUAGE_MODES, default: 'auto' },
    aspectRatio: { type: String, enum: ASPECT_RATIOS, default: '9:16' },
    clipCount: { type: Number, min: 1, max: 20, default: 5 },
    targetDuration: { type: Number, min: 10, max: 180, default: 45 },
    transcriptDisplay: { type: String, enum: TRANSCRIPT_DISPLAY, default: 'auto' },
    theme: { type: String, enum: ['dark', 'light'], default: 'dark' },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254, index: true },
    passwordHash: { type: String, required: true, select: false },
    displayName: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    preferences: { type: preferencesSchema, default: () => ({}) },
    role: { type: String, enum: ['user', 'admin'], default: 'user' }, // 'admin' opens the admin panel (see also ADMIN_EMAILS)
  },
  { timestamps: true },
);

userSchema.methods.setPassword = async function setPassword(plain) {
  this.passwordHash = await bcrypt.hash(plain, 10);
};

userSchema.methods.verifyPassword = function verifyPassword(plain) {
  return bcrypt.compare(plain, this.passwordHash || '');
};

userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    email: this.email,
    displayName: this.displayName,
    preferences: this.preferences,
    role: this.role || 'user',
    createdAt: this.createdAt,
  };
};

export const User = mongoose.model('User', userSchema);
