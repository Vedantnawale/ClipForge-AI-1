import { Router } from 'express';
import { z } from 'zod';
import { User } from '../models/index.js';
import { asyncHandler, conflict, unauthorized, badRequest } from '../lib/errors.js';
import { validate, ASPECT_RATIOS, LANGUAGE_MODES, TRANSCRIPT_DISPLAY } from '../lib/validate.js';
import { requireAuth, setAuthCookie, clearAuthCookie } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';

const router = Router();

const registerSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  displayName: z.string().trim().min(1).max(80),
});
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1).max(128) });

const preferencesSchema = z.object({
  languageMode: z.enum(LANGUAGE_MODES).optional(),
  aspectRatio: z.enum(ASPECT_RATIOS).optional(),
  clipCount: z.number().int().min(1).max(20).optional(),
  targetDuration: z.number().min(10).max(180).optional(),
  transcriptDisplay: z.enum(TRANSCRIPT_DISPLAY).optional(),
  theme: z.enum(['dark', 'light']).optional(),
});
const updateMeSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  preferences: preferencesSchema.optional(),
  currentPassword: z.string().max(128).optional(),
  newPassword: z.string().min(8).max(128).optional(),
});

router.post('/register', authLimiter, validate(registerSchema), asyncHandler(async (req, res) => {
  const { email, password, displayName } = req.body;
  if (await User.exists({ email: email.toLowerCase() })) throw conflict('An account with that email already exists');
  const user = new User({ email, displayName });
  await user.setPassword(password);
  await user.save();
  setAuthCookie(res, user);
  res.status(201).json({ user: user.toPublic() });
}));

router.post('/login', authLimiter, validate(loginSchema), asyncHandler(async (req, res) => {
  const user = await User.findOne({ email: req.body.email.toLowerCase() }).select('+passwordHash');
  if (!user || !(await user.verifyPassword(req.body.password))) throw unauthorized('Incorrect email or password');
  setAuthCookie(res, user);
  res.json({ user: user.toPublic() });
}));

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user.toPublic() });
});

router.patch('/me', requireAuth, validate(updateMeSchema), asyncHandler(async (req, res) => {
  const { displayName, preferences, currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (displayName) user.displayName = displayName;
  if (preferences) Object.assign(user.preferences, preferences);
  if (newPassword) {
    if (!currentPassword) throw badRequest('Current password is required to set a new password');
    if (!(await user.verifyPassword(currentPassword))) throw unauthorized('Current password is incorrect');
    await user.setPassword(newPassword);
  }
  await user.save();
  res.json({ user: user.toPublic() });
}));

export default router;
