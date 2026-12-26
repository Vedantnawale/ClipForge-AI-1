import { Router } from 'express';
import { z } from 'zod';
import { Theme } from '../models/index.js';
import { asyncHandler, notFound, conflict } from '../lib/errors.js';
import { validate, captionStyleSchema, themeSchema, assertObjectId } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';

/**
 * The user's own reel themes: a caption design plus the theme settings
 * (effects, scene, transition, title look) saved under a name, to reuse on
 * any clip. The built-in themes live in shared/themes and need no API.
 */
const router = Router();
router.use(requireAuth);

const MAX_THEMES = 100;
const body = z.object({
  name: z.string().trim().min(1).max(80),
  caption: captionStyleSchema.partial(),
  theme: themeSchema.omit({ id: true, name: true }),
});

async function loadOwned(userId, id) {
  assertObjectId(id, 'theme id');
  const theme = await Theme.findOne({ _id: id, owner: userId });
  if (!theme) throw notFound('Theme not found');
  return theme;
}

router.get('/', asyncHandler(async (req, res) => {
  const themes = await Theme.find({ owner: req.user._id }).sort({ updatedAt: -1 }).limit(MAX_THEMES);
  res.json({ themes: themes.map((t) => t.toPublic()) });
}));

router.post('/', validate(body), asyncHandler(async (req, res) => {
  if (await Theme.countDocuments({ owner: req.user._id }) >= MAX_THEMES) throw conflict(`You can keep up to ${MAX_THEMES} themes; delete one first`);
  const theme = await Theme.create({ owner: req.user._id, ...req.body });
  res.status(201).json({ theme: theme.toPublic() });
}));

router.patch('/:id', validate(body.partial()), asyncHandler(async (req, res) => {
  const theme = await loadOwned(req.user._id, req.params.id);
  for (const k of ['name', 'caption', 'theme']) if (req.body[k] !== undefined) theme[k] = req.body[k];
  theme.markModified('caption'); theme.markModified('theme');
  await theme.save();
  res.json({ theme: theme.toPublic() });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const theme = await loadOwned(req.user._id, req.params.id);
  await theme.deleteOne();
  res.status(204).end();
}));

export default router;
