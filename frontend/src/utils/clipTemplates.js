import { itemDuration, newId } from './timeline.js';

/**
 * Clip templates: the whole look of a clip (shape, caption look, layout
 * choice, titles, zooms, overlays, music, sound effects, progress bar and
 * audio clean-up) saved under a name and put on another clip in one click.
 * Kept in this browser (localStorage), like the caption looks.
 *
 * Overlays, music and sound effects point at files uploaded to ONE project,
 * so a template only carries them onto clips of the project it was made in;
 * everything else works in any project.
 */
const KEY = 'clipforge.clipTemplates';
const r3 = (n) => Math.round(n * 1000) / 1000;

export function loadTemplates() {
  try { const list = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(list) ? list.filter((t) => t && t.id && t.name) : []; } catch { return []; }
}
export function saveTemplates(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage full or blocked: the template stays for this visit only */ }
}

/** A template from the clip being edited (`form` = the editor form, `comp` / `item` = the clip's own timeline and its video item). */
export function makeTemplate(name, { projectId, form, comp, item }) {
  const e = form.editor;
  const copy = (list) => (list || []).map((x) => ({ ...x }));
  return {
    id: `tpl-${Date.now().toString(36)}`, name: String(name).trim().slice(0, 60), projectId,
    editor: { aspectRatio: e.aspectRatio, resolution: e.resolution, format: e.format, captionsEnabled: e.captionsEnabled, audioEnabled: e.audioEnabled, volume: e.volume, captionStyle: { ...e.captionStyle }, theme: e.theme ? { ...e.theme } : null },
    layout: form.framing.layout,
    overlays: copy(item.overlays), music: copy(item.music), sfx: copy(item.sfx), texts: copy(item.texts), zooms: copy(item.zooms),
    progressBar: comp.progressBar ? { ...comp.progressBar } : null,
    audioFx: comp.audioFx ? { ...comp.audioFx } : null,
    look: comp.look ? { ...comp.look } : null,
  };
}

/** What a template holds, in a few words (for its button). */
export function templateSummary(t) {
  const parts = [t.editor?.aspectRatio];
  const n = (list, one, many) => { if (list?.length) parts.push(`${list.length} ${list.length === 1 ? one : many}`); };
  n(t.texts, 'title', 'titles'); n(t.zooms, 'zoom', 'zooms'); n(t.overlays, 'overlay', 'overlays'); n([...(t.music || []), ...(t.sfx || [])], 'sound', 'sounds');
  if (t.progressBar?.enabled) parts.push('progress bar');
  return parts.filter(Boolean).join(' · ');
}

/**
 * Puts a template on a clip: returns the editor settings to merge, the layout
 * choice, the clip's timeline with the template's extras (new ids, nothing
 * starting after the clip ends) and how many file-based items were left out
 * because the template comes from another project.
 */
export function applyTemplate(tpl, { projectId, clipDur, comp, item }) {
  const same = tpl.projectId === projectId;
  const fit = (list) => (list || []).filter((x) => (x.at || 0) < clipDur - 0.2).map((x) => ({ ...x, id: newId(), at: r3(x.at || 0), out: r3((x.in || 0) + Math.min(itemDuration(x), 3600)) }));
  const files = ['overlays', 'music', 'sfx'];
  const skipped = same ? 0 : files.reduce((n, k) => n + (tpl[k] || []).length, 0);
  const next = { ...item, texts: fit(tpl.texts), zooms: fit(tpl.zooms) };
  for (const k of files) next[k] = same ? fit(tpl[k]) : item[k] || [];
  return {
    editor: tpl.editor || {},
    layout: tpl.layout || null,
    comp: { ...comp, video: comp.video.map((v) => (v.id === item.id ? next : v)), progressBar: tpl.progressBar || comp.progressBar, audioFx: tpl.audioFx || comp.audioFx, look: tpl.look || comp.look },
    skipped,
  };
}
