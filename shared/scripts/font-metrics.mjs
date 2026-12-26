#!/usr/bin/env node
/**
 * Reads the TrueType files in shared/fonts and writes shared/fontMetrics.js:
 * for every file its family, weight, italic flag and the numbers the caption
 * engine needs to size and fit text the same way libass does.
 *
 *   node shared/scripts/font-metrics.mjs
 *
 * Run it again after adding or removing a font file. No dependencies: the few
 * tables needed (head, hhea, OS/2, name, cmap, hmtx) are parsed by hand.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(here, '..', 'fonts');
const SYSTEM = [['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'], ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']];

function parse(file) {
  const b = fs.readFileSync(file);
  const n = b.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < n; i += 1) { const o = 12 + i * 16; tables[b.toString('latin1', o, o + 4)] = { off: b.readUInt32BE(o + 8), len: b.readUInt32BE(o + 12) }; }
  const t = (tag) => tables[tag]?.off;
  const upm = b.readUInt16BE(t('head') + 18);
  const hhea = t('hhea');
  const numH = b.readUInt16BE(hhea + 34);
  const os2 = t('OS/2');
  const weight = b.readUInt16BE(os2 + 4);
  const fsSelection = b.readUInt16BE(os2 + 62);
  const winAsc = b.readUInt16BE(os2 + 74), winDesc = b.readUInt16BE(os2 + 76);
  const hAsc = b.readInt16BE(hhea + 4), hDesc = b.readInt16BE(hhea + 6);
  // name table: family (id 1, the name libass and fontconfig match on)
  const nm = t('name');
  const count = b.readUInt16BE(nm + 2), strOff = nm + b.readUInt16BE(nm + 4);
  const names = {};
  for (let i = 0; i < count; i += 1) {
    const o = nm + 6 + i * 12;
    const platform = b.readUInt16BE(o), id = b.readUInt16BE(o + 6), len = b.readUInt16BE(o + 8), off = b.readUInt16BE(o + 10);
    const raw = b.subarray(strOff + off, strOff + off + len);
    if (platform === 3) names[id] = Buffer.from(raw).swap16().toString('utf16le');
    else if (platform === 1 && !names[id]) names[id] = raw.toString('latin1');
  }
  // cmap format 4 (BMP) → glyph ids, then hmtx advances
  const cm = t('cmap');
  let sub = 0;
  for (let i = 0; i < b.readUInt16BE(cm + 2); i += 1) {
    const o = cm + 4 + i * 8;
    const off = cm + b.readUInt32BE(o + 4);
    if (b.readUInt16BE(off) === 4) { sub = off; if (b.readUInt16BE(o) === 3) break; }
  }
  const segX2 = b.readUInt16BE(sub + 6);
  const endO = sub + 14, startO = endO + segX2 + 2, deltaO = startO + segX2, rangeO = deltaO + segX2;
  const glyph = (code) => {
    for (let i = 0; i < segX2; i += 2) {
      if (b.readUInt16BE(endO + i) < code) continue;
      const start = b.readUInt16BE(startO + i);
      if (start > code) return 0;
      const delta = b.readInt16BE(deltaO + i), range = b.readUInt16BE(rangeO + i);
      if (!range) return (code + delta) & 0xffff;
      const g = b.readUInt16BE(rangeO + i + range + (code - start) * 2);
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  };
  const hm = t('hmtx');
  const adv = (code) => { const g = glyph(code); return b.readUInt16BE(hm + Math.min(g, numH - 1) * 4) / upm; };
  // typical English caption text: letter frequencies decide the average, a space is counted on its own
  const sample = 'the quick brown fox jumps over a lazy dog and everything is going to be really great today';
  const avg = (s) => { const chars = [...s.replace(/ /g, '')]; return chars.reduce((a, ch) => a + adv(ch.charCodeAt(0)), 0) / chars.length; };
  const r = (x) => Math.round(x * 1000) / 1000;
  return {
    family: names[1], weight, italic: Boolean(fsSelection & 1),
    // libass sizes a font so that winAscent + winDescent is the font size; a browser sizes by the em box
    cssScale: r(upm / (winAsc + winDesc)),
    // where the baseline sits inside that line box, from its top (0..1)
    baseline: r(winAsc / (winAsc + winDesc)),
    // the same for the browser's own line box (hhea), so the preview can line text up with the export
    hheaAsc: r(hAsc / upm), hheaDesc: r(-hDesc / upm),
    lower: r(avg(sample)), upper: r(avg(sample.toUpperCase())), space: r(adv(32)),
  };
}

const files = fs.readdirSync(FONT_DIR).filter((f) => /\.(ttf|otf)$/i.test(f)).sort();
const families = {};
for (const f of files) {
  const m = parse(path.join(FONT_DIR, f));
  const fam = (families[m.family] ||= { files: [] });
  fam.files.push({ file: f, weight: m.weight, italic: m.italic });
  // the regular upright file gives the family's numbers
  if (!fam.metrics || (!m.italic && Math.abs(m.weight - 400) < Math.abs(fam.metrics.weight - 400))) fam.metrics = m;
}
const out = {};
for (const [name, fam] of Object.entries(families)) {
  const { cssScale, baseline, hheaAsc, hheaDesc, lower, upper, space } = fam.metrics;
  out[name] = { cssScale, baseline, hheaAsc, hheaDesc, lower, upper, space, files: fam.files };
}
const system = {};
for (const [file] of SYSTEM) {
  if (!fs.existsSync(file)) continue;
  const m = parse(file);
  if (!system[m.family]) system[m.family] = { cssScale: m.cssScale, baseline: m.baseline, hheaAsc: m.hheaAsc, hheaDesc: m.hheaDesc, lower: m.lower, upper: m.upper, space: m.space };
}
const body = `/** Written by shared/scripts/font-metrics.mjs. Do not edit by hand. */
export const BUNDLED_METRICS = ${JSON.stringify(out, null, 2)};

/** Fonts that are not shipped with the app but are common on servers. */
export const SYSTEM_METRICS = ${JSON.stringify(system, null, 2)};
`;
fs.writeFileSync(path.join(here, '..', 'fontMetrics.js'), body);
console.log(`${Object.keys(out).length} families from ${files.length} files`);
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(20), v.cssScale, v.lower, v.upper, v.files.map((f) => `${f.weight}${f.italic ? 'i' : ''}`).join(','));
