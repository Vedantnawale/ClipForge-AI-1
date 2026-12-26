import { assTime } from './time.js';
import { ensureWords, groupLines } from './words.js';
import { overlayEffects, OVERLAY_ZOOM_FROM } from './timeline.js';
import { CAPTION_ANIMATIONS, ANIMATION_INFO, DEFAULT_CAPTION_STYLE, usesDesignEngine, safeFont } from '../../../shared/captions/style.js';
import { buildCaptionPlan } from '../../../shared/captions/plan.js';
import { planToAss, assDocument } from '../../../shared/captions/ass.js';

/**
 * Builds ASS (Advanced SubStation Alpha) subtitle documents for libass.
 *
 * Two modes:
 *  - animation "none": one dialogue line per caption segment (classic subtitles)
 *  - animated styles (karaoke, comic, pill, pop, reveal): captions are split into
 *    short word groups and every word is timed to the audio using the word
 *    timestamps from the transcript (or a proportional estimate when a caption
 *    was edited by hand). The animation is expressed with standard ASS override
 *    tags (\kf, \t, \alpha, \fscx, \4c ...) so FFmpeg's subtitles filter renders
 *    it without any extra tooling.
 *
 * Times are clip-relative seconds. No watermark/branding is ever added.
 *
 * Styles that use the caption design system (a newer animation, or any of its
 * fields such as letter spacing, an entrance, a gradient…) are laid out by the
 * shared engine instead (shared/captions): `buildAssLayers` returns their
 * events, split into the ones in front of the picture and the ones that go
 * behind the picture card of a "card" scene.
 */

export { CAPTION_ANIMATIONS, ANIMATION_INFO, DEFAULT_CAPTION_STYLE, safeFont };

function hexToAss(hex, alpha = '00') {
  // ASS colours are &HAABBGGRR
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '#FFFFFF');
  if (!m) return `&H${alpha}FFFFFF`;
  return `&H${alpha}${m[3]}${m[2]}${m[1]}`.toUpperCase();
}

/** Colour for use inside an override tag: &HBBGGRR& */
function tagColour(hex) {
  return `${hexToAss(hex).slice(0, 2)}${hexToAss(hex).slice(4)}&`;
}

function escapeAssText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N');
}

const ALIGNMENT = { bottom: 2, center: 5, top: 8 };

export const TEXT_DEFAULTS = { x: 0.5, y: 0.2, size: 0.06, color: '#FFFFFF', background: true, bgColor: '#000000', bold: true };

/**
 * Titles / text overlays as ASS: one style per text and one or two events.
 * `texts` are [{ start, end, text, x, y, size, color, background, bgColor,
 * bold, font, inEffect, inDuration, outEffect, outDuration }] with times in
 * seconds on the output, `x` / `y` the centre of the text in fractions of the
 * frame and `size` the font size as a fraction of the frame height. The appear
 * / disappear effects are the overlay ones (fade, zoom, slide from a side); a
 * text with both gets two events that meet in the middle, because ASS allows
 * one \move per line. Returns `{ styles, events }` (lines to add to a script).
 */
export function buildTextEvents(texts, video, fontName = 'DejaVu Sans') {
  const { width, height } = video;
  const styles = [], events = [];
  (texts || []).forEach((raw, k) => {
    const t = { ...TEXT_DEFAULTS, ...raw };
    const dur = t.end - t.start;
    const body = escapeAssText(String(t.text || '').trim());
    if (!(dur > 0.05) || !body) return;
    const px = Math.max(8, Math.round(height * Math.max(0.01, Math.min(0.4, t.size))));
    const box = t.background !== false;
    const outline = box ? Math.max(2, Math.round(px * 0.22)) : Math.max(1, Math.round(px * 0.07));
    styles.push(`Style: T${k},${safeFont(t.font, fontName)},${px},${hexToAss(t.color)},${hexToAss(t.color)},${box ? hexToAss(t.bgColor, '26') : '&H00000000'},&H00000000,${t.bold === false ? 0 : -1},0,0,0,100,100,0,0,${box ? 3 : 1},${outline},0,5,0,0,0,1`);
    const x = Math.round(width * Math.max(0, Math.min(1, t.x))), y = Math.round(height * Math.max(0, Math.min(1, t.y)));
    const { enter, exit } = overlayEffects(t, dur);
    // a slide starts / ends one whole frame away, so the text is off screen whatever its width
    const off = { left: [-width, 0], right: [width, 0], top: [0, -height], bottom: [0, height] };
    const z = Math.round(OVERLAY_ZOOM_FROM * 100);
    const line = (start, end, tags) => events.push(`Dialogue: 1,${assTime(start)},${assTime(end)},T${k},,0,0,0,,{\\an5${tags}}${body}`);
    const enterTags = (ms) => {
      if (enter.type === 'fade') return `\\pos(${x},${y})\\fad(${ms},0)`;
      if (enter.type === 'zoom') return `\\pos(${x},${y})\\fscx${z}\\fscy${z}\\t(0,${ms},\\fscx100\\fscy100)`;
      if (off[enter.type]) return `\\move(${x + off[enter.type][0]},${y + off[enter.type][1]},${x},${y},0,${ms})`;
      return `\\pos(${x},${y})`;
    };
    const exitTags = (len, ms) => {
      const from = Math.max(0, Math.round(len * 1000) - ms), to = Math.round(len * 1000);
      if (exit.type === 'fade') return `\\pos(${x},${y})\\fad(0,${ms})`;
      if (exit.type === 'zoom') return `\\pos(${x},${y})\\t(${from},${to},\\fscx${z}\\fscy${z})`;
      if (off[exit.type]) return `\\move(${x},${y},${x + off[exit.type][0]},${y + off[exit.type][1]},${from},${to})`;
      return `\\pos(${x},${y})`;
    };
    const inMs = Math.round(enter.duration * 1000), outMs = Math.round(exit.duration * 1000);
    if (enter.type !== 'none' && exit.type !== 'none') {
      const mid = t.start + dur / 2;
      line(t.start, mid, enterTags(inMs));
      line(mid, t.end, exitTags(t.end - mid, outMs));
    } else if (exit.type !== 'none') line(t.start, t.end, exitTags(dur, outMs));
    else line(t.start, t.end, enterTags(inMs));
  });
  return { styles, events };
}

export function wrapCaption(text, maxChars = 38) {
  const words = String(text).trim().split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3).join('\n');
}

/** Luminance-based pick of a dark or light text colour to sit on `hex`. */
function contrastText(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return '#101010';
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.5 ? '#101010' : '#FFFFFF';
}

/**
 * Splits clip-relative captions into word groups ("chunks"), each one display line.
 * Returns [{ start, end, words:[{start,end,text}] }].
 */
export function buildWordChunks(captions, { maxChars = 26, maxWords = 4 } = {}) {
  const chunks = [];
  const sorted = (captions || []).filter((c) => c && c.end > c.start && String(c.text || '').trim()).sort((a, b) => a.start - b.start);
  let lastCaptionEnd = 0;
  for (const c of sorted) {
    const words = ensureWords(c);
    lastCaptionEnd = Math.max(lastCaptionEnd, c.end);
    for (const line of groupLines(words, { maxChars, maxWords })) chunks.push({ start: line[0].start, words: line, captionEnd: c.end });
  }
  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    const last = ch.words[ch.words.length - 1];
    const next = chunks[i + 1];
    let end = next ? Math.min(next.start, last.end + 1.0) : Math.max(last.end, Math.min(ch.captionEnd, last.end + 1.0));
    if (end - ch.start < 0.3) end = ch.start + 0.3;
    if (next && end > next.start) next.start = Math.max(next.start, end); // never overlap chunks
    ch.end = end;
    delete ch.captionEnd;
  }
  return chunks;
}

/**
 * @param {Array<{start:number,end:number,text:string,words?:Array}>} captions clip-relative
 * @param {{width:number,height:number}} video output dimensions
 * @param {object} style caption style (see validate.captionStyleSchema)
 * @param {string} fontName default font (the style's own `font` wins when set)
 * @param {Array} texts title / text overlays to add (see buildTextEvents)
 */
export function buildAss(captions, video, style = {}, fontName = 'DejaVu Sans', texts = []) {
  if (usesDesignEngine(style)) return buildAssLayers(captions, video, style, fontName, texts).front;
  const s = { ...DEFAULT_CAPTION_STYLE, ...(style || {}) };
  const captionFont = safeFont(s.font, fontName);
  const extra = buildTextEvents(texts, video, fontName);
  const animation = CAPTION_ANIMATIONS.includes(s.animation) ? s.animation : 'none';
  const { width, height } = video;
  const fontSize = Math.max(12, Math.min(140, Math.round((s.fontSize ?? 48) * (height / 1280))));
  const fontColor = s.fontColor || '#FFFFFF';
  const highlight = s.highlightColor || '#FFD400';
  const outlinePx = s.outline === false ? 0 : Math.max(1, Math.round(fontSize * 0.07));
  const alignment = ALIGNMENT[s.position] ?? 2;
  const marginV = Math.round(height * 0.08);
  const bold = s.bold === false ? 0 : -1;
  const uppercase = typeof style?.uppercase === 'boolean' ? style.uppercase : animation === 'comic';
  const charWidth = fontSize * (uppercase ? 0.66 : 0.56);
  const maxChars = Math.max(10, Math.floor((width * 0.86) / charWidth));

  // Style colours: for karaoke the "sung" colour is Primary and the unsung colour is Secondary.
  const primary = hexToAss(animation === 'karaoke' ? highlight : fontColor);
  const secondary = hexToAss(fontColor);
  let borderStyle = s.background ? 3 : 1; // 3 = opaque box
  let outline = outlinePx;
  let backColour = s.background ? '&H80000000' : '&H00000000';
  let shadow = 0;
  if (animation === 'pill') {
    // libass draws BorderStyle-3 boxes per line, not per word, so the pill is a thick
    // rounded outline in the highlight colour around the spoken word (per-run \3c works).
    borderStyle = 1;
    outline = Math.max(1, Math.round(fontSize * 0.06));
    backColour = '&H00000000';
  } else if (animation === 'comic') {
    borderStyle = 1;
    outline = Math.max(2, Math.round(fontSize * 0.1));
    shadow = Math.max(1, Math.round(fontSize * 0.05));
    backColour = '&H00000000';
  } else if (borderStyle === 3) {
    outline = Math.max(2, Math.round(fontSize * 0.12)); // padding of the box
  }

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${captionFont},${fontSize},${primary},${secondary},&H00000000,${backColour},${bold},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},40,40,${marginV},1`,
    ...extra.styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events = [];
  const dialogue = (start, end, text) => events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${text}`);
  const prep = (t) => escapeAssText(uppercase ? String(t).toUpperCase() : String(t));

  if (animation === 'none') {
    for (const c of captions || []) {
      if (!c || !(c.end > c.start)) continue;
      const text = prep(wrapCaption(c.text, Math.max(16, maxChars + 8)));
      if (text) dialogue(c.start, c.end, text);
    }
    return header.concat(events, extra.events).join('\n') + '\n';
  }

  const chunks = buildWordChunks(captions, { maxChars, maxWords: Math.max(1, Math.min(8, s.maxWordsPerLine || 4)) });
  const fc = tagColour(fontColor), hc = tagColour(highlight), dark = tagColour(contrastText(highlight));
  const outTag = `\\bord${outline}`;

  for (const ch of chunks) {
    const n = ch.words.length;
    if (animation === 'karaoke') {
      // One event; \kf sweeps Secondary -> Primary over each word's duration (centiseconds).
      const parts = ch.words.map((w, i) => {
        const until = i < n - 1 ? ch.words[i + 1].start : w.end;
        const cs = Math.max(1, Math.round((until - w.start) * 100));
        return `{\\kf${cs}}${prep(w.text)}${i < n - 1 ? ' ' : ''}`;
      });
      dialogue(ch.start, ch.end, parts.join(''));
      continue;
    }
    // State machine: one event per spoken word (k = index of the word being spoken).
    for (let k = 0; k < n; k += 1) {
      const start = ch.words[k].start;
      const end = k < n - 1 ? ch.words[k + 1].start : ch.end;
      if (!(end > start)) continue;
      const runs = ch.words.map((w, i) => {
        const text = prep(w.text);
        let tag;
        if (animation === 'reveal') {
          if (i < k) tag = `\\alpha&H00&\\1c${fc}`;
          else if (i === k) tag = `\\alpha&HFF&\\t(0,140,\\alpha&H00&)\\1c${fc}`;
          else tag = '\\alpha&HFF&';
        } else if (animation === 'pop') {
          if (i < k) tag = `\\alpha&H00&\\fscx100\\fscy100\\1c${fc}`;
          else if (i === k) tag = `\\alpha&H00&\\1c${hc}\\fscx70\\fscy70\\t(0,110,\\fscx118\\fscy118)\\t(110,230,\\fscx100\\fscy100)`;
          else tag = '\\alpha&HFF&\\fscx100\\fscy100';
        } else if (animation === 'comic') {
          if (i === k) tag = `\\1c${hc}\\bord${Math.round(outline * 1.4)}\\fscx106\\fscy106`;
          else tag = `\\1c${fc}${outTag}\\fscx100\\fscy100`;
        } else { // pill
          if (i === k) tag = `\\1c${dark}\\3c${hc}\\xbord${Math.round(fontSize * 0.3)}\\ybord${Math.round(fontSize * 0.16)}\\shad0`;
          else tag = `\\1c${fc}\\3c&H000000&\\bord${outline}\\shad0`;
        }
        const sep = i < n - 1 ? ' ' : '';
        return `{${tag}}${text}${sep}`;
      });
      dialogue(start, end, runs.join(''));
    }
  }
  return header.concat(events, extra.events).join('\n') + '\n';
}

/**
 * Captions (and titles) as libass documents for a render.
 * Returns `{ front, back }`: `front` is burned over the finished picture,
 * `back` (null when empty) under the picture card of a "card" scene.
 * `opts.faces`: bands of the frame that hold a face (see faceZonesFor);
 * `opts.card`: true when the scene is a card, the only case where lines can go behind.
 */
export function buildAssLayers(captions, video, style = {}, fontName = 'DejaVu Sans', texts = [], { faces = [], card = false } = {}) {
  if (!usesDesignEngine(style)) return { front: buildAss(captions, video, style, fontName, texts), back: null };
  const extra = buildTextEvents(texts, video, fontName);
  const plan = buildCaptionPlan(captions, video, card ? style : { ...style, depth: null }, { defaultFont: fontName, faces });
  const ass = planToAss(plan);
  return {
    front: assDocument(video, [...ass.styles, ...extra.styles], [...ass.front, ...extra.events]),
    back: ass.back.length ? assDocument(video, ass.styles, ass.back) : null,
  };
}

export function buildSrt(captions) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const ts = (sec) => {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    const ms = Math.round((sec - Math.floor(sec)) * 1000);
    return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
  };
  return (captions || [])
    .filter((c) => c && c.end > c.start && c.text)
    .map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text.trim()}\n`)
    .join('\n');
}
