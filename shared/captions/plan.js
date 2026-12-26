import { buildWordChunks, balanceLines, ensureWords, round3 } from './words.js';
import { pickKeyword } from './keywords.js';
import { resolveStyle, contrastText } from './style.js';
import { textWidth, hasBold, hasItalic } from '../fonts.js';

/**
 * The caption layout engine. It turns captions + a style into a PLAN: a list
 * of blocks, each a few lines of words placed on the frame in pixels, with
 * everything that moves written down as plain data (when a word appears, what
 * it looks like while it is spoken, how the block comes and goes).
 *
 * Two small drivers read a plan: `ass.js` writes it as libass events for the
 * export, and the editor draws it with DOM elements. Neither makes a layout
 * decision of its own, which is what keeps the preview and the export alike.
 *
 * Plan      { frame, style, blocks }
 * Block     { start, end, x, align, lines, box, gradient, enter, exit, decor }   times in seconds
 * Line      { y, h, size, words, layer }      y = middle of the line, h = its height, px
 * Word      { text, space, t0, t1, font, size, bold, italic, color,
 *             pre, appear, active, post, sweep }                                  t0 / t1 in ms from block.start
 */

const MOVES = ['rise', 'drop', 'slideleft', 'slideright'];
const up = (s, on) => (on ? String(s).toUpperCase() : String(s));
const msFrom = (t, start) => Math.max(0, Math.round((t - start) * 1000));

/** One word of a block, in the plain "always visible" state; callers add the animation fields. */
function makeWord(w, blockStart, S, nextStart, extra = {}) {
  return {
    text: up(w.text, extra.uppercase ?? S.uppercase), space: true,
    t0: msFrom(w.start, blockStart), t1: msFrom(nextStart ?? w.end, blockStart),
    font: S.font, size: S.px, bold: S.bold, italic: S.italic, color: S.color,
    pre: 1, appear: null, active: null, post: null, sweep: false,
    ...extra,
  };
}

/** Words of a chunk with their "spoken until" time (the next word's start, so the highlight never blinks off between words). */
function chunkWords(chunk, S, each) {
  const n = chunk.words.length;
  return chunk.words.map((w, i) => {
    const word = makeWord(w, chunk.start, S, i < n - 1 ? chunk.words[i + 1].start : chunk.end);
    each?.(word, i, n);
    return word;
  });
}

/** Styling of the emphasised word: the accent font (never a faux bold or italic), bigger, in the highlight colour. */
function accent(word, S, scale = 1.3) {
  word.font = S.accentFont;
  word.bold = S.bold && hasBold(S.accentFont);
  word.italic = S.accentFont !== S.font ? hasItalic(S.accentFont) && S.accentItalic !== false : S.italic;
  word.size = Math.round(S.px * scale);
  word.color = S.highlight;
  word.key = true;
}

const lineText = (words) => words.map((w) => w.text).join(' ');
const lineWidth = (words, S) => words.reduce((sum, w, i) => sum + textWidth(w.text + (i < words.length - 1 && w.space ? ' ' : ''), { font: w.font, size: w.size, spacing: S.spacing }), 0);

/** Character budget of one line for the style's font and size (the old engine's rule, with the real width of the chosen font). */
export function maxCharsFor(S, frame) {
  const m = S.metrics;
  const charW = S.px * m.cssScale * (S.uppercase ? m.upper : m.lower) * 1.08 + S.spacing;
  return Math.max(6, Math.floor((frame.width * 0.86) / Math.max(1, charW)));
}

/** Finishes a block: shrinks lines that would not fit, then stacks them around the anchor. */
function layout(block, S, frame, { top } = {}) {
  const room = S.maxWidth;
  for (const line of block.lines) {
    const w = lineWidth(line.words, S);
    if (w > room) { const k = Math.max(0.35, room / w); for (const word of line.words) word.size = Math.max(10, Math.floor(word.size * k)); }
    line.size = Math.max(...line.words.map((x) => x.size));
    line.h = Math.round(line.size * S.lineSpacing);
    line.layer = line.layer || 'front';
  }
  const total = block.lines.reduce((a, l) => a + l.h, 0);
  let y0 = top ?? (S.valign === 'bottom' ? S.anchorY - total : S.valign === 'top' ? S.anchorY : S.anchorY - total / 2);
  // keep the whole block inside the frame / the safe area
  const lo = S.safe.top * frame.height, hi = S.safe.bottom * frame.height;
  if (top === undefined) y0 = Math.max(Math.min(lo, hi - total), Math.min(y0, hi - total));
  block.top = Math.round(y0); block.height = total;
  let y = y0;
  for (const line of block.lines) { line.y = Math.round(y + line.h / 2); y += line.h; }
  block.x = block.x ?? S.x;
  block.align = block.align || S.align;
  block.box = block.box === undefined ? S.box : block.box;
  block.gradient = block.gradient === undefined ? S.gradient : block.gradient;
  block.enter = block.enter || S.enter;
  block.exit = block.exit || S.exit;
  // libass moves a line once: a block that slides in fades out
  if (MOVES.includes(block.enter.type) && MOVES.includes(block.exit.type)) block.exit = { type: 'fade', ms: block.exit.ms };
  block.shift = Math.round(S.px * 0.6); // how far a rise / drop / slide travels
  block.blurPx = Math.max(2, Math.round(S.px * 0.22)); // how soft a blur-in starts
  block.decor = block.decor || [];
  // a block that zooms or blurs in as a whole does not also pop / blur its words (one move per property, in the export and in the preview)
  if (['zoom', 'blur'].includes(block.enter.type)) for (const line of block.lines) for (const w of line.words) if (w.appear && w.appear.type !== 'fade') w.appear = { type: 'fade', ms: w.appear.ms };
  return block;
}

/** Moves a centred block out of the bands where faces are ([{ y0, y1 }] in px), to the nearer free side. */
function dodgeFaces(block, zones, S, frame) {
  if (!zones?.length || !S.avoidFaces) return;
  const lo = S.safe.top * frame.height, hi = S.safe.bottom * frame.height;
  for (const z of zones) {
    const a = block.top, b = block.top + block.height;
    if (b <= z.y0 || a >= z.y1) continue;
    const below = z.y1 + S.px * 0.2, above = z.y0 - S.px * 0.2 - block.height;
    const next = below + block.height <= hi ? below : above >= lo ? above : null;
    if (next === null) continue;
    const dy = Math.round(next - block.top);
    block.top += dy;
    for (const line of block.lines) line.y += dy;
  }
}

/* ---------- the looks ---------- */

/** Whole sentence at once, broken into balanced lines (classic subtitles, lower third). */
function sentenceBlocks(captions, S, frame, { maxLines }) {
  const out = [];
  for (const c of captions) {
    const text = String(c.text || '').trim();
    if (!text || !(c.end > c.start)) continue;
    const words = text.split(/\s+/).map((t) => makeWord({ text: t, start: c.start, end: c.end }, c.start, S, c.end));
    const lines = balanceLines(words, { maxWidth: S.maxWidth, maxLines, width: (w) => textWidth(w.text, { font: w.font, size: w.size, spacing: S.spacing }), space: textWidth(' ', { font: S.font, size: S.px }) });
    out.push({ start: c.start, end: c.end, lines: lines.map((ws) => ({ words: ws })) });
  }
  return out;
}

/** One line per word group; `each` gives every word its animation. */
function flowBlocks(chunks, S, each) {
  return chunks.map((ch, index) => ({ start: ch.start, end: ch.end, lines: [{ words: chunkWords(ch, S, (w, i, n) => each(w, i, n, ch, index)) }] }));
}

function typewriterBlocks(chunks, S) {
  return chunks.map((ch) => {
    const words = [];
    ch.words.forEach((w) => {
      const chars = [...up(w.text, S.uppercase)];
      const span = Math.max(0.04, w.end - w.start);
      chars.forEach((c, k) => {
        const t = w.start + (span * k) / chars.length;
        words.push(makeWord({ text: c, start: t, end: t }, ch.start, S, t, { uppercase: false, pre: 0, space: k === chars.length - 1 }));
      });
    });
    return { start: ch.start, end: ch.end, lines: [{ words }] };
  });
}

/** One big keyword per beat, helper words small above and below it, the side changing from beat to beat. */
function kineticBlocks(chunks, S, frame) {
  const sides = ['center', 'left', 'center', 'right'];
  const small = Math.max(12, Math.round(S.px * 0.6));
  return chunks.map((ch, index) => {
    let k = pickKeyword(ch.words, { min: 0.25 });
    if (k < 0) k = ch.words.reduce((best, w, i) => (w.text.length > ch.words[best].text.length ? i : best), 0);
    const n = ch.words.length;
    const until = (i) => (i < n - 1 ? ch.words[i + 1].start : ch.end);
    const helper = (w, i) => makeWord(w, ch.start, S, until(i), { uppercase: false, size: small, bold: false, pre: 0, appear: { type: 'fade', ms: S.ms(140) } });
    // every third beat the keyword is set in the accent font, in the text colour, the way a script word breaks up a run of block capitals
    const script = S.accentFont !== S.font && index % 3 === 2;
    const key = makeWord(ch.words[k], ch.start, S, until(k), { uppercase: script ? false : S.uppercase, pre: 0, appear: { type: 'pop', ms: S.ms(220) }, key: true });
    key.font = script ? S.accentFont : S.font;
    key.bold = S.bold && hasBold(key.font);
    key.italic = false;
    key.color = script ? S.color : S.highlight;
    const target = S.maxWidth * (script ? 0.8 : 0.98);
    const unit = textWidth(key.text, { font: key.font, size: 100, spacing: 0 });
    key.size = Math.round(Math.max(S.px, Math.min(S.px * 3.2, frame.height * 0.2, (target / Math.max(1, unit)) * 100)));
    const align = S.alignSet ? S.align : sides[index % sides.length];
    const lines = [];
    if (k > 0) lines.push({ words: ch.words.slice(0, k).map(helper) });
    lines.push({ words: [key], layer: S.behind ? 'back' : 'front' });
    if (k < n - 1) lines.push({ words: ch.words.slice(k + 1).map((w, i) => helper(w, k + 1 + i)) });
    return { start: ch.start, end: ch.end, lines, align, x: align === 'left' ? S.marginX : align === 'right' ? frame.width - S.marginX : Math.round(frame.width / 2), box: null };
  });
}

/**
 * Lines that build up on a page (magazine, storytelling): every line is its
 * own block that stays until the page is full or the sentence is over.
 */
function stackBlocks(chunks, S, frame, { maxLines, each, lineScale = 1 }) {
  const pages = [];
  let page = null;
  for (const ch of chunks) {
    if (!page || page.sentence !== ch.sentence || page.lines.length >= maxLines) { page = { sentence: ch.sentence, lines: [] }; pages.push(page); }
    page.lines.push(ch);
  }
  const out = [];
  pages.forEach((p, pageIndex) => {
    const end = p.lines[p.lines.length - 1].end;
    const made = p.lines.map((ch, li) => {
      const next = p.lines[li + 1];
      const words = chunkWords(ch, S, (w, i, n) => each(w, i, n, ch, { line: li, page: pageIndex, lineEnd: msFrom(next ? next.start : end, ch.start), last: !next }));
      return { start: ch.start, end, lines: [{ words }] };
    });
    // lay the page out as one column so the lines sit under each other, then split it back into one block per line
    const column = layout({ start: p.lines[0].start, end, lines: made.map((b) => b.lines[0]) }, { ...S, lineSpacing: S.lineSpacing * lineScale }, frame);
    made.forEach((b, i) => { const l = column.lines[i]; out.push(layout({ ...b, lines: [{ ...l }] }, S, frame, { top: l.y - l.h / 2 })); });
  });
  return out;
}

/**
 * @param {Array} captions clip-relative [{ start, end, text, words? }]
 * @param {{width:number,height:number}} frame the output frame
 * @param {object} style a stored caption style
 * @param {{defaultFont?:string, faces?:Array<{y0:number,y1:number}>}} opts `faces`: bands of the frame (fractions of its height) that hold a face
 */
export function buildCaptionPlan(captions, frame, style = {}, { defaultFont = 'DejaVu Sans', faces = [] } = {}) {
  const S = resolveStyle(style, frame, defaultFont);
  S.alignSet = Boolean(style?.align);
  S.accentItalic = style?.accentItalic;
  const list = (captions || []).filter((c) => c && c.end > c.start && String(c.text || '').trim()).sort((a, b) => a.start - b.start);
  const a = S.animation;
  const chunkOpts = { maxChars: maxCharsFor(S, frame), maxWords: S.maxWords };
  const chunks = () => buildWordChunks(list, chunkOpts);
  let blocks;
  let done = false; // stack looks lay themselves out
  if (a === 'none') blocks = sentenceBlocks(list, S, frame, { maxLines: 3 });
  else if (a === 'lowerthird') {
    blocks = sentenceBlocks(list, S, frame, { maxLines: 2 });
  } else if (a === 'karaoke') blocks = flowBlocks(chunks(), S, (w) => { w.sweep = true; w.active = { color: S.highlight }; });
  else if (a === 'highlight') blocks = flowBlocks(chunks(), S, (w) => { w.active = { color: S.highlight }; });
  else if (a === 'comic') blocks = flowBlocks(chunks(), S, (w) => { w.active = { color: S.highlight, scale: 1.06 }; });
  else if (a === 'pill') blocks = flowBlocks(chunks(), S, (w) => { w.active = { color: contrastText(S.highlight), box: S.highlight }; });
  else if (a === 'pop') blocks = flowBlocks(chunks(), S, (w) => { w.pre = 0; w.appear = { type: 'pop', ms: S.ms(230) }; w.active = { color: S.highlight }; });
  else if (a === 'reveal') blocks = flowBlocks(chunks(), S, (w) => { w.pre = 0; w.appear = { type: 'fade', ms: S.ms(140) }; });
  else if (a === 'emphasis') {
    blocks = chunks().map((ch) => {
      const k = pickKeyword(ch.words);
      return { start: ch.start, end: ch.end, lines: [{ words: chunkWords(ch, S, (w, i) => { if (i === k) { accent(w, S, 1.35); w.active = { scale: 1.08 }; } }) }] };
    });
  } else if (a === 'typewriter') blocks = typewriterBlocks(chunks(), S);
  else if (a === 'kinetic') blocks = kineticBlocks(buildWordChunks(list, { maxChars: Math.min(chunkOpts.maxChars, 18), maxWords: Math.min(S.maxWords, 3) }), S, frame);
  else if (a === 'magazine') {
    done = true;
    blocks = stackBlocks(chunks(), S, frame, {
      maxLines: 4,
      each: (w, i, n, ch, at) => {
        w.pre = 0; w.appear = { type: 'blur', ms: S.ms(180) };
        if (i === pickKeyword(ch.words)) { accent(w, S, 1.45); if (at.line !== 0) w.color = S.color; }
      },
    });
  } else if (a === 'story') {
    done = true;
    blocks = stackBlocks(chunks(), S, frame, {
      maxLines: 3,
      each: (w, i, n, ch, at) => { w.pre = 0; w.appear = { type: 'fade', ms: S.ms(160) }; if (!at.last) { w.t1 = at.lineEnd; w.post = { alpha: 0.5 }; } },
    });
  } else blocks = [];

  if (!done) blocks = blocks.map((b) => layout(b, S, frame));
  if (a === 'lowerthird') {
    // a short accent line above the text, as wide as a few letters
    const bw = Math.round(S.px * 2.2), bh = Math.max(2, Math.round(S.px * 0.08));
    for (const b of blocks) {
      const x = b.align === 'right' ? b.x - bw : b.align === 'center' ? b.x - bw / 2 : b.x;
      b.decor = [{ type: 'bar', x: Math.round(x), y: Math.round(b.top - bh - S.px * 0.22), w: bw, h: bh, color: S.highlight }];
    }
  }
  const zones = (faces || []).map((z) => ({ y0: z.y0 * frame.height, y1: z.y1 * frame.height }));
  for (const b of blocks) {
    if (S.valign === 'middle' && !done) dodgeFaces(b, zones, S, frame);
    b.start = round3(b.start); b.end = round3(Math.max(b.end, b.start + 0.05));
    b.dur = Math.round((b.end - b.start) * 1000);
  }
  return { frame: { width: frame.width, height: frame.height }, style: S, blocks };
}

/**
 * Where the faces are in a framed picture, as bands of its height (fractions).
 * A crop band is centred on the person it follows, so the face sits a little
 * above the middle of every band. Used to keep centred captions off faces.
 */
export function faceZonesFor(layout) {
  if (!layout?.bands?.length || !(layout.height > 0)) return [];
  return layout.bands.filter((b) => b.mode === 'crop' && b.out).map((b) => ({ y0: (b.out.y + b.out.h * 0.2) / layout.height, y1: (b.out.y + b.out.h * 0.6) / layout.height }));
}

export { ensureWords, lineText };
