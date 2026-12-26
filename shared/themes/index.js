import { CAPTION_PRESETS, replaceStyle } from '../captions/presets.js';
import { DEFAULT_EFFECTS, DEFAULT_SCENE, resolveEffects, resolveScene } from './effects.js';

/**
 * The reel theme library. A theme is pure data: a caption design, a set of
 * picture effects, a scene (full-frame picture or a picture card on a
 * coloured page), a transition for joins and the look of its titles. Adding a
 * theme is adding one entry here; no renderer code changes.
 *
 * Applying a theme copies its values onto the clip (see `applyTheme`), so the
 * user can then change any of them and a render never depends on this file.
 */
const preset = (id) => CAPTION_PRESETS.find((p) => p.id === id).style;
const cap = (id, over = {}) => ({ ...preset(id), ...over });
const fx = (over) => ({ ...DEFAULT_EFFECTS, ...over });
const full = { ...DEFAULT_SCENE, type: 'full' };
const card = (over) => ({ ...DEFAULT_SCENE, type: 'card', ...over });
const title = (over) => ({ font: 'Poppins', color: '#FFFFFF', background: false, bgColor: '#000000', bold: true, size: 0.06, y: 0.2, inEffect: 'fade', outEffect: 'fade', uppercase: false, ...over });

export const THEME_CATEGORIES = [
  { id: 'cinematic', name: 'Cinematic' },
  { id: 'creator', name: 'Social media creator' },
  { id: 'story', name: 'Documentary & storytelling' },
  { id: 'creative', name: 'Creative' },
];

export const THEMES = [
  /* ---------------- cinematic ---------------- */
  {
    id: 'cinematic-travel', name: 'Cinematic Travel', category: 'cinematic',
    description: 'Teal shadows, warm skin, cinema bars and a slow push in. Quiet spaced-out subtitles.',
    palette: ['#0E3B43', '#F2A65A', '#FFFFFF'],
    caption: cap('lower-third', { font: 'Bebas Neue', fontSize: 50, letterSpacing: 0.14, highlightColor: '#F2A65A', bold: false }),
    effects: fx({ grade: 'teal-orange', letterbox: 0.45, grain: 0.14, vignette: 0.3, push: 0.5, leak: 0.25, opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'dissolve', duration: 0.6 },
    title: title({ font: 'Italiana', size: 0.075, y: 0.45, bold: false, uppercase: true }),
  },
  {
    id: 'dark-cinematic', name: 'Dark Cinematic', category: 'cinematic',
    description: 'Crushed, cold and desaturated with heavy corners. Small capitals, widely spaced.',
    palette: ['#0B0F14', '#5E7C8A', '#E8E8E8'],
    caption: cap('minimal', { font: 'Barlow Condensed', fontSize: 44, bold: false, uppercase: true, letterSpacing: 0.16, fontColor: '#E8E8E8', shadow: 0.06, enter: 'fade', exit: 'fade' }),
    effects: fx({ grade: 'dark-cine', vignette: 0.6, letterbox: 0.7, grain: 0.18, opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'fade', duration: 0.7 },
    title: title({ font: 'Barlow Condensed', size: 0.07, y: 0.5, uppercase: true, color: '#E8E8E8' }),
  },
  {
    id: 'film-look', name: 'Film Look', category: 'cinematic',
    description: 'Faded blacks, warm stock, grain you can see, a little halation and flicker. Serif words that fade in.',
    palette: ['#3A2E25', '#E9C89B', '#FFF4DC'],
    caption: cap('storytelling', { animation: 'reveal', font: 'DM Serif Display', fontSize: 58, fontColor: '#FFF4DC', maxWordsPerLine: 4 }),
    effects: fx({ grade: 'film', grain: 0.38, vignette: 0.28, flicker: 0.2, glow: 0.25 }),
    scene: full, transition: { type: 'dissolve', duration: 0.6 },
    title: title({ font: 'DM Serif Display', size: 0.065, y: 0.25, bold: false, color: '#FFF4DC' }),
  },
  {
    id: 'moody-aesthetic', name: 'Moody Aesthetic', category: 'cinematic',
    description: 'Muted green-teal tones with soft glow. A light sans with one italic serif word per line.',
    palette: ['#1F2A2A', '#8FA89B', '#EDEDED'],
    caption: cap('keyword-emphasis', { font: 'Lato', accentFont: 'Instrument Serif', bold: false, fontSize: 56, fontColor: '#EDEDED', highlightColor: '#C9D6C3', outline: false, shadow: 0.06 }),
    effects: fx({ grade: 'moody', vignette: 0.45, grain: 0.2, glow: 0.3 }),
    scene: full, transition: { type: 'blur', duration: 0.6 },
    title: title({ font: 'Instrument Serif', size: 0.07, y: 0.22, bold: false, color: '#EDEDED' }),
  },
  {
    id: 'luxury-editorial', name: 'Luxury Editorial', category: 'cinematic',
    description: 'Soft gold grade and bloom. Thin fashion capitals with one calligraphic word in gold.',
    palette: ['#1A1612', '#D4AF6A', '#F7F1E6'],
    caption: cap('keyword-emphasis', { font: 'Italiana', accentFont: 'Great Vibes', bold: false, uppercase: false, fontSize: 60, letterSpacing: 0.06, fontColor: '#F7F1E6', highlightColor: '#D4AF6A', outline: false, shadow: 0.05, enter: 'fade', exit: 'fade' }),
    effects: fx({ grade: 'luxe', glow: 0.35, vignette: 0.18, push: 0.35, opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'dissolve', duration: 0.8 },
    title: title({ font: 'Italiana', size: 0.08, y: 0.3, bold: false, uppercase: true, color: '#F7F1E6' }),
  },

  /* ---------------- social media creator ---------------- */
  {
    id: 'modern-creator', name: 'Modern Instagram Creator', category: 'creator',
    description: 'Bright, punchy colour. Big bold words that pop in one by one, a quick zoom to open.',
    palette: ['#111111', '#FFE600', '#FFFFFF'],
    caption: cap('bold-center', { font: 'Poppins', fontSize: 76, maxWordsPerLine: 3, positionY: 0.66, outlineWidth: 0.09 }),
    effects: fx({ grade: 'vivid', opening: 'zoom' }),
    scene: full, transition: { type: 'zoom', duration: 0.4 },
    title: title({ font: 'Poppins', size: 0.065, y: 0.16, background: true, bgColor: '#FFE600', color: '#111111', inEffect: 'zoom' }),
  },
  {
    id: 'minimal-clean', name: 'Minimal Clean', category: 'creator',
    description: 'Almost untouched picture. Dark text on a soft white rounded box.',
    palette: ['#FFFFFF', '#111111', '#2563EB'],
    caption: cap('minimal', { animation: 'highlight', font: 'Lato', fontSize: 42, bold: true, fontColor: '#111111', highlightColor: '#2563EB', background: true, backgroundColor: '#FFFFFF', backgroundOpacity: 0.94, borderRadius: 0.6, outline: false, shadow: 0, maxWordsPerLine: 5 }),
    effects: fx({ grade: 'clean' }),
    scene: full, transition: { type: 'dissolve', duration: 0.4 },
    title: title({ font: 'Lato', size: 0.05, y: 0.14, background: true, bgColor: '#FFFFFF', color: '#111111' }),
  },
  {
    id: 'bold-typography', name: 'Bold Typography', category: 'creator',
    description: 'Poster-size condensed capitals in the middle of the frame, the spoken word in red.',
    palette: ['#000000', '#FF3B30', '#FFFFFF'],
    caption: cap('bold-center', { animation: 'comic', font: 'Anton', fontSize: 104, highlightColor: '#FF3B30', maxWordsPerLine: 2, positionY: 0.62, outlineWidth: 0.06, shadow: 0.06 }),
    effects: fx({ grade: 'vivid', gradeAmount: 0.7, vignette: 0.2, opening: 'flash' }),
    scene: full, transition: { type: 'flash', duration: 0.3 },
    title: title({ font: 'Anton', size: 0.09, y: 0.18, uppercase: true, bold: false, inEffect: 'top' }),
  },
  {
    id: 'dynamic-captions', name: 'Dynamic Captions', category: 'creator',
    description: 'Lines rise into place and the spoken word jumps onto a purple box.',
    palette: ['#1B1033', '#7C3AED', '#FFFFFF'],
    caption: cap('highlight-box', { fontSize: 58, enter: 'rise', maxWordsPerLine: 3 }),
    effects: fx({ grade: 'vivid', gradeAmount: 0.6, opening: 'zoom' }),
    scene: full, transition: { type: 'slideleft', duration: 0.4 },
    title: title({ font: 'Poppins', size: 0.06, y: 0.16, background: true, bgColor: '#7C3AED', inEffect: 'left' }),
  },
  {
    id: 'viral-storytelling', name: 'Viral Storytelling', category: 'creator',
    description: 'Hand-held energy with a slow zoom. The key word of every line is bigger and yellow.',
    palette: ['#101010', '#FFD400', '#FFFFFF'],
    caption: cap('keyword-emphasis', { font: 'Poppins', accentFont: 'Archivo Black', fontSize: 56, positionY: 0.64, outlineWidth: 0.09, maxWordsPerLine: 3 }),
    effects: fx({ grade: 'vivid', gradeAmount: 0.8, shake: 0.3, push: 0.5, opening: 'flash' }),
    scene: full, transition: { type: 'zoom', duration: 0.35 },
    title: title({ font: 'Archivo Black', size: 0.065, y: 0.17, background: true, bgColor: '#FFD400', color: '#101010', inEffect: 'zoom' }),
  },

  /* ---------------- documentary & storytelling ---------------- */
  {
    id: 'documentary-film', name: 'Documentary Film', category: 'story',
    description: 'Natural, slightly desaturated picture with thin bars. An interview-style lower third.',
    palette: ['#1C1C1C', '#E0B050', '#F2F2F2'],
    caption: cap('lower-third', { font: 'Lato', fontSize: 44, bold: true, letterSpacing: 0.05, uppercase: false, highlightColor: '#E0B050' }),
    effects: fx({ grade: 'doc', letterbox: 0.3, grain: 0.12, vignette: 0.2, opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'fade', duration: 0.6 },
    title: title({ font: 'Lato', size: 0.045, y: 0.8, uppercase: true, background: true, bgColor: '#1C1C1C' }),
  },
  {
    id: 'vintage-memories', name: 'Vintage Memories', category: 'story',
    description: 'Sepia, heavy grain, flicker and a drifting light leak. Typewriter-face words fade in.',
    palette: ['#4A3728', '#D9B88F', '#F5E9D3'],
    caption: cap('typewriter', { animation: 'reveal', font: 'Special Elite', fontSize: 54, fontColor: '#F5E9D3', background: false, shadow: 0.07 }),
    effects: fx({ grade: 'vintage', grain: 0.5, vignette: 0.55, flicker: 0.4, leak: 0.35, leakColor: '#FFB36B', opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'dissolve', duration: 0.8 },
    title: title({ font: 'Special Elite', size: 0.055, y: 0.22, bold: false, color: '#F5E9D3' }),
  },
  {
    id: 'emotional-storytelling', name: 'Emotional Storytelling', category: 'story',
    description: 'Warm, soft and glowing with a slow push in. Serif lines build up while earlier ones dim.',
    palette: ['#3B2A22', '#F0C9A0', '#FFF7EC'],
    caption: cap('storytelling', { fontColor: '#FFF7EC', fontSize: 56, enter: 'fade' }),
    effects: fx({ grade: 'warm', glow: 0.45, vignette: 0.32, push: 0.45, opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'dissolve', duration: 0.9 },
    title: title({ font: 'DM Serif Display', size: 0.06, y: 0.24, bold: false, color: '#FFF7EC' }),
  },
  {
    id: 'journal-diary', name: 'Journal / Diary', category: 'story',
    description: 'The video is a photo stuck on a paper page; handwriting is written out underneath it.',
    palette: ['#F4EFE4', '#2B2B2B', '#B4553A'],
    caption: cap('typewriter', { font: 'Kalam', fontSize: 58, bold: false, fontColor: '#2B2B2B', highlightColor: '#B4553A', background: false, outline: false, shadow: 0, positionY: 0.86, maxWordsPerLine: 4, safeZones: false }),
    effects: fx({ grade: 'pastel', grain: 0.16 }),
    scene: card({ background: '#F4EFE4', cardScale: 0.7, cardY: 0.42, radius: 0.03 }),
    transition: { type: 'dissolve', duration: 0.5 },
    title: title({ font: 'Kalam', size: 0.05, y: 0.045, color: '#2B2B2B', bold: true }),
  },
  {
    id: 'retro-film', name: 'Retro Film', category: 'story',
    description: 'Seventies colour, tape fringing, grain and flicker. Chunky orange display type.',
    palette: ['#2A1A0E', '#FF8A1F', '#FFE9C7'],
    caption: cap('bold-center', { font: 'Righteous', fontSize: 68, uppercase: false, fontColor: '#FFE9C7', highlightColor: '#FF8A1F', outlineColor: '#2A1A0E', shadow: 0.08, position: 'bottom', maxWordsPerLine: 3 }),
    effects: fx({ grade: 'retro', chroma: 0.6, grain: 0.42, flicker: 0.28, vignette: 0.4, opening: 'flash' }),
    scene: full, transition: { type: 'wipe', duration: 0.5 },
    title: title({ font: 'Righteous', size: 0.07, y: 0.2, bold: false, color: '#FF8A1F' }),
  },

  /* ---------------- creative ---------------- */
  {
    id: 'neon-cyberpunk', name: 'Neon / Cyberpunk', category: 'creative',
    description: 'Magenta and cyan night colour, bloom and colour fringing. Techno type, the spoken word in pink.',
    palette: ['#12062B', '#00F0FF', '#FF2BD6'],
    caption: cap('word-highlight', { font: 'Audiowide', fontSize: 46, bold: false, fontColor: '#00F0FF', highlightColor: '#FF2BD6', outlineColor: '#2B0A5E', outlineWidth: 0.1, shadow: 0.08, maxWordsPerLine: 3 }),
    effects: fx({ grade: 'neon', glow: 0.6, chroma: 0.5, vignette: 0.38, grain: 0.1, opening: 'flash' }),
    scene: full, transition: { type: 'pixelize', duration: 0.4 },
    title: title({ font: 'Michroma', size: 0.045, y: 0.16, bold: false, color: '#00F0FF', uppercase: true }),
  },
  {
    id: 'magazine-editorial', name: 'Magazine Editorial', category: 'creative',
    description: 'A cream page with the video as a rounded picture card. Green ink type stacks up above it, one italic serif word per line.',
    palette: ['#F6F3EA', '#14532D', '#E58BB5'],
    caption: cap('magazine', { fontColor: '#14532D', highlightColor: '#E58BB5', shadow: 0, fontSize: 60, positionY: 0.14, safeZones: false }),
    effects: fx({ grade: 'clean' }),
    scene: card({ background: '#F6F3EA', cardScale: 0.7, cardY: 0.62, radius: 0.09 }),
    transition: { type: 'slideup', duration: 0.5 },
    title: title({ font: 'Instrument Serif', size: 0.06, y: 0.955, bold: false, color: '#14532D' }),
  },
  {
    id: 'kinetic-typography', name: 'Kinetic Typography', category: 'creative',
    description: 'A black stage. One huge red keyword per beat slides behind the picture, with a white script word now and then.',
    palette: ['#050505', '#FF1E1E', '#FFFFFF'],
    caption: cap('kinetic', { highlightColor: '#FF1E1E', positionY: 0.2, depth: 'behind', fontSize: 84, safeZones: false }),
    effects: fx({ grade: 'dark-cine', gradeAmount: 0.6, vignette: 0.3 }),
    scene: card({ background: '#050505', cardScale: 0.8, cardY: 0.6, radius: 0.025 }),
    transition: { type: 'flash', duration: 0.25 },
    title: title({ font: 'Michroma', size: 0.03, y: 0.06, bold: false, uppercase: true }),
  },
  {
    id: 'minimalist-typography', name: 'Minimalist Typography', category: 'creative',
    description: 'Black and white, nothing extra. Small, light, widely spaced words fade in at the centre.',
    palette: ['#FFFFFF', '#000000', '#8A8A8A'],
    caption: cap('minimal', { animation: 'reveal', font: 'Lato', fontSize: 46, bold: false, letterSpacing: 0.08, position: 'center', positionY: 0.7, shadow: 0.05, maxWordsPerLine: 4 }),
    effects: fx({ grade: 'mono', vignette: 0.15, opening: 'fade', ending: 'fade' }),
    scene: full, transition: { type: 'fade', duration: 0.5 },
    title: title({ font: 'Lato', size: 0.04, y: 0.5, bold: false, uppercase: true }),
  },
  {
    id: 'split-screen', name: 'Split Screen', category: 'creative',
    description: 'The picture sits in the top part of the frame; a bold yellow panel below carries heavy black type.',
    palette: ['#FFE600', '#111111', '#FF3B30'],
    caption: cap('bold-center', { animation: 'comic', font: 'Archivo Black', fontSize: 70, fontColor: '#111111', highlightColor: '#FF3B30', outline: false, shadow: 0, positionY: 0.84, maxWordsPerLine: 2, safeZones: false }),
    effects: fx({ grade: 'vivid', gradeAmount: 0.6 }),
    scene: card({ background: '#FFE600', cardScale: 0.66, cardY: 0.36, radius: 0.03 }),
    transition: { type: 'slideup', duration: 0.4 },
    title: title({ font: 'Archivo Black', size: 0.04, y: 0.035, color: '#111111', bold: false, uppercase: true }),
  },
];

export const getTheme = (id) => THEMES.find((t) => t.id === id) || null;

/** The part of a theme that is stored on a clip / timeline. */
export function themeSettings(theme) {
  return { id: theme.id, name: theme.name, effects: { ...DEFAULT_EFFECTS, ...theme.effects }, scene: { ...DEFAULT_SCENE, ...theme.scene }, transition: { ...theme.transition }, title: { ...theme.title } };
}

/**
 * What applying a theme sets: a complete caption style (replacing the old
 * look) and the theme settings. The caption TEXT is never touched.
 */
export function applyTheme(theme) {
  return { captionStyle: replaceStyle(theme.caption), theme: themeSettings(theme) };
}

/** A theme the user saved from a clip: the same shape as a built-in one. */
export function customTheme({ id, name, caption, theme }) {
  return { id, name, category: 'custom', description: 'Saved by you.', palette: [theme?.scene?.type === 'card' ? theme.scene.background : '#111111', caption?.highlightColor || '#FFD400', caption?.fontColor || '#FFFFFF'], caption: { ...caption }, effects: { ...DEFAULT_EFFECTS, ...(theme?.effects || {}) }, scene: { ...DEFAULT_SCENE, ...(theme?.scene || {}) }, transition: theme?.transition || { type: 'dissolve', duration: 0.5 }, title: theme?.title || title({}) };
}

/** The fonts a theme needs (for loading them in the editor before it is shown). */
export function themeFonts(theme) {
  return [...new Set([theme.caption?.font, theme.caption?.accentFont, theme.title?.font].filter(Boolean))];
}

/**
 * Titles a theme suggests for the start and the end of a clip, as text items
 * of the clip's timeline (see clipTextSchema). They are ordinary titles: the
 * user can edit, move or delete them.
 */
export function themeTitles(theme, { clipTitle, duration, newId }) {
  const t = theme.title || {};
  const base = { x: 0.5, y: t.y ?? 0.2, size: t.size ?? 0.06, color: t.color || '#FFFFFF', background: Boolean(t.background), bgColor: t.bgColor || '#000000', bold: t.bold !== false, font: t.font || null, inEffect: t.inEffect || 'fade', inDuration: 0.4, outEffect: t.outEffect || 'fade', outDuration: 0.4 };
  const text = (s) => (t.uppercase ? String(s).toUpperCase() : String(s));
  const len = Math.min(2.6, Math.max(1.2, duration * 0.3));
  const out = [];
  if (clipTitle?.trim()) out.push({ ...base, id: newId(), text: text(clipTitle.trim()).slice(0, 300), at: 0, in: 0, out: len });
  if (duration > len * 2 + 1) out.push({ ...base, id: newId(), text: text('Follow for more'), at: Math.round((duration - Math.min(2, len)) * 100) / 100, in: 0, out: Math.min(2, len) });
  return out;
}

export { resolveEffects, resolveScene };
export * from './effects.js';
