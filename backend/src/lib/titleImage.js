import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { safeFont, TEXT_DEFAULTS } from './captions.js';
import { fontFiles } from '../../../shared/fonts.js';

/**
 * Titles that contain emoji are drawn to a PNG and laid over the video as an
 * image, because libass (which burns in the other titles and the captions)
 * can only draw emoji in one flat colour. The drawing is done by a headless
 * Chrome / Chromium with the same CSS as the editor's preview
 * (TitleLayer.jsx), so the export looks like what was on screen.
 *
 * The browser is optional (CHROME_PATH, or the first of google-chrome /
 * chromium / chromium-browser on the PATH): without one the title is left to
 * libass and its emoji come out in one colour.
 */
const EMOJI = /\p{Extended_Pictographic}/u;
export const hasEmoji = (s) => EMOJI.test(String(s || ''));

/** libass sizes a font by its full line height, a browser by its em box (same factor as the preview). */
export const ASS_TO_CSS = 0.86;
const BROWSERS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const RUN_TIMEOUT_MS = 20_000;

let browser;
/** Path of the browser used for drawing, or null when there is none. */
export async function findBrowser() {
  if (browser !== undefined) return browser;
  const candidates = [process.env.CHROME_PATH, ...BROWSERS.flatMap((b) => (process.env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, b)))].filter(Boolean);
  browser = null;
  for (const c of candidates) {
    if (await fsp.access(c, fsp.constants.X_OK).then(() => true, () => false)) { browser = c; break; }
  }
  return browser;
}

const run = (bin, args) => new Promise((resolve, reject) => {
  execFile(bin, args, { timeout: RUN_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** One emoji as typed: a pictograph with its skin tone / joined parts, or a flag. */
export const EMOJI_RUN = /(\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}]|\u200D\p{Extended_Pictographic})*)/gu;
// emoji get the colour font first: text fonts such as DejaVu Sans carry plain one-colour versions of some of them
const markup = (line) => line.split(EMOJI_RUN).map((part, i) => (i % 2 ? `<i>${esc(part)}</i>` : esc(part))).join('');
const colour = (c, fallback) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : fallback);
const even = (n) => { const v = Math.ceil(n); return v + (v % 2); };

/** Sizes of a title drawn on a frame `height` px tall, as the preview computes them. */
export function titleMetrics(text, height) {
  const t = { ...TEXT_DEFAULTS, ...text };
  const px = Math.max(6, height * Math.max(0.01, Math.min(0.4, t.size)) * ASS_TO_CSS);
  const box = t.background !== false;
  const pad = box ? px * 0.26 : 0;
  const glow = box ? 0 : Math.max(1, px * 0.07);
  return { t, px, box, pad, glow };
}

/** The page the browser draws: the title centred in the window on a see-through background. */
/** @font-face rules that load a bundled family from `fontsDir` (nothing for a font installed on the server). */
export function fontFaces(family, fontsDir) {
  if (!fontsDir) return '';
  return fontFiles(family).map((f) => `@font-face{font-family:"${family}";src:url("${pathToFileURL(path.join(fontsDir, f.file)).href}");font-weight:${f.weight};font-style:${f.italic ? 'italic' : 'normal'}}`).join('\n');
}

export function titleHtml(text, height, fontName = 'DejaVu Sans', fontsDir = null) {
  const { t, px, box, pad, glow } = titleMetrics(text, height);
  const f = (n) => n.toFixed(2);
  const shadow = box ? 'none' : `0 0 ${f(glow)}px #000, 0 0 ${f(glow)}px #000, 0 0 ${f(Math.max(1, px * 0.05))}px #000`;
  const lines = String(t.text || '').trim().split('\n').map((line, i) => `<div${i && box ? ` style="margin-top:${f(-pad * 0.5)}px"` : ''}><span>${markup(line) || ' '}</span></div>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
${fontFaces(safeFont(t.font, fontName), fontsDir)}
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
body{display:flex;align-items:center;justify-content:center}
#t{display:inline-block;text-align:center;white-space:pre;padding:${f(glow * 3)}px;font-size:${f(px)}px;line-height:1.16;font-weight:${t.bold === false ? 400 : 700};font-family:"${safeFont(t.font, fontName)}","DejaVu Sans",Arial,sans-serif;color:${colour(t.color, '#FFFFFF')};text-shadow:${shadow}}
#t i{font-style:normal;font-weight:400;font-family:"Noto Color Emoji","Apple Color Emoji","Segoe UI Emoji",sans-serif}
#t span{display:inline-block;background:${box ? `${colour(t.bgColor, '#000000')}D9` : 'transparent'};padding:${box ? `${f(pad * 0.55)}px ${f(pad)}px` : 0}}
</style><div id="t">${lines}</div>
<script>const r=document.getElementById('t').getBoundingClientRect();document.body.setAttribute('data-size',Math.ceil(r.width)+'x'+Math.ceil(r.height));</script>`;
}

/**
 * Draws one title. Returns `{ buffer, box }` where `box` is the image's place
 * on the frame in pixels (centred on the title's x / y), or null when there
 * is no browser to draw with.
 */
export async function renderTitleImage(text, video, fontName = 'DejaVu Sans', fontsDir = null) {
  const bin = await findBrowser();
  if (!bin) return null;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clipforge-title-'));
  try {
    const page = path.join(dir, 'title.html'), png = path.join(dir, 'title.png');
    await fsp.writeFile(page, titleHtml(text, video.height, fontName, fontsDir), 'utf8');
    const url = pathToFileURL(page).href;
    const base = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1', `--user-data-dir=${path.join(dir, 'profile')}`];
    // first pass measures the title, second pass photographs a window of that size
    const dom = await run(bin, [...base, `--window-size=${video.width * 2},${video.height}`, '--dump-dom', url]);
    const m = /data-size="(\d+)x(\d+)"/.exec(dom);
    if (!m) throw new Error('could not measure the title');
    const w = even(Math.min(Number(m[1]), video.width * 4)), h = even(Math.min(Number(m[2]), video.height * 2));
    await run(bin, [...base, '--default-background-color=00000000', `--window-size=${w},${h}`, `--screenshot=${png}`, url]);
    const buffer = await fsp.readFile(png);
    // the PNG header carries the real size (a browser may refuse a very small window)
    const width = buffer.readUInt32BE(16), height = buffer.readUInt32BE(20);
    const t = { ...TEXT_DEFAULTS, ...text };
    const cx = video.width * Math.max(0, Math.min(1, t.x)), cy = video.height * Math.max(0, Math.min(1, t.y));
    return { buffer, box: { x: Math.round(cx - width / 2), y: Math.round(cy - height / 2), w: width, h: height } };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
