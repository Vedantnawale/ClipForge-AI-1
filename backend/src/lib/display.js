import { romanizeCaption, romanizeDevanagari } from './romanize.js';

/** Languages whisper reports that are written in Devanagari. */
const DEVANAGARI_LANGS = new Set(['hi', 'mr', 'ne', 'sa']);

/**
 * Decides whether captions/transcript text should be shown romanized (Hinglish)
 * or in the original script.
 *   explicit 'romanized' / 'original' win;
 *   'auto' -> romanized for Hindi/Hinglish projects (language mode or detected language).
 */
export function resolveDisplay(project, override) {
  const mode = override || project?.settings?.transcriptDisplay || 'auto';
  if (mode === 'romanized' || mode === 'original') return mode;
  const lm = project?.settings?.languageMode;
  const lang = project?.transcript?.language;
  if (lm === 'hinglish' || lm === 'hi' || DEVANAGARI_LANGS.has(lang)) return 'romanized';
  return 'original';
}

export function applyDisplay(captions, display) {
  if (display !== 'romanized') return captions;
  return (captions || []).map((c) => romanizeCaption(typeof c.toObject === 'function' ? c.toObject() : c));
}

/** Public clip payload with captions in the resolved display form. */
export function clipForDisplay(clip, project, override) {
  const pub = clip.toPublic();
  const display = resolveDisplay(project, override);
  if (display !== 'romanized') return { ...pub, display };
  return { ...pub, title: romanizeDevanagari(pub.title), excerpt: romanizeDevanagari(pub.excerpt || ''), captions: applyDisplay(pub.captions, display), display };
}
