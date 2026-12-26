import { useEffect, useState } from 'react';
import { fontFiles, isBundled } from '../../../shared/fonts.js';
import { fontUrl } from '../api/client.js';

/**
 * Loads the bundled fonts (shared/fonts) on demand: a family's files are
 * fetched the first time something on the page needs it, never all at once.
 * The export reads the very same files, so the preview shows the real letters.
 */
const state = new Map(); // family -> Promise

export function ensureFont(family) {
  if (!family || !isBundled(family) || typeof FontFace === 'undefined') return Promise.resolve();
  if (state.has(family)) return state.get(family);
  const files = fontFiles(family);
  const single = files.filter((f) => !f.italic).length < 2; // a one-weight family is used for every weight, as libass does
  const job = Promise.all(files.map((f) => {
    const face = new FontFace(family, `url("${fontUrl(f.file)}")`, { weight: single ? '100 900' : String(f.weight >= 600 ? 700 : 400), style: f.italic ? 'italic' : 'normal' });
    return face.load().then((loaded) => { document.fonts.add(loaded); }).catch(() => { /* the fallback font is shown */ });
  }));
  state.set(family, job);
  return job;
}

/** Loads the given families and re-draws the caller when they have arrived. Returns a number that changes on arrival. */
export function useFonts(families) {
  const key = [...new Set((families || []).filter(Boolean))].sort().join('|');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!key) return undefined;
    let dead = false;
    Promise.all(key.split('|').map(ensureFont)).then(() => { if (!dead) setTick((n) => n + 1); });
    return () => { dead = true; };
  }, [key]);
  return tick;
}
