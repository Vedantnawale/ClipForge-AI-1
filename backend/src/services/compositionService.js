import crypto from 'node:crypto';
import { Asset, Clip, Composition, Export, Project } from '../models/index.js';
import { storage, keys } from '../lib/storage/index.js';
import { computeFrame } from '../lib/ffmpeg.js';
import { computeLayout, renderPlan, LAYOUTS } from '../lib/layout.js';
import { timelinePositions, shiftCaptions, hideCaptionsDuring, itemDuration, placeAttachments, attachLegacyTracks, keepRanges, cutTime } from '../lib/timeline.js';
import { captionsRelativeTo } from '../lib/time.js';
import { resolveDisplay, applyDisplay } from '../lib/display.js';
import { ProcessingError, conflict, notFound, badRequest } from '../lib/errors.js';
import { assertObjectId } from '../lib/validate.js';
import { createJob } from './jobService.js';
import { enqueue } from '../queues/index.js';
import { publishEvent } from '../lib/events.js';

/**
 * Timeline compositions: creation from clips, validation of the references an
 * edit makes, resolution of every item into FFmpeg inputs + framing for the
 * renderer, and the preview / export jobs. Rendering itself lives in
 * lib/timeline.js (pure) and renderProcessor.js (I/O).
 */

const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);
const newId = () => crypto.randomUUID().slice(0, 8);

export async function loadOwnedComposition(userId, id) {
  assertObjectId(id, 'composition id');
  const comp = await Composition.findOne({ _id: id, owner: userId });
  if (!comp) throw notFound('Timeline not found');
  await migrateLegacyTracks(comp);
  return comp;
}

/** True when a stored timeline still has items on the old separate overlay / music / sfx tracks. */
export const hasLegacyTracks = (comp) => Boolean(comp && ((comp.overlays || []).length || (comp.audio || []).some((t) => (t.items || []).length)));

/**
 * One-time migration of a stored timeline: overlays and audio from the old
 * separate tracks become attachments of the video item that was playing at
 * their start. Saves when something moved; returns the count.
 */
export async function migrateLegacyTracks(comp) {
  if (!hasLegacyTracks(comp)) return 0;
  const c = plain(comp);
  const { video, moved } = attachLegacyTracks(c.video, c.transitions, c.overlays, c.audio);
  comp.video = video;
  comp.overlays = [];
  comp.audio = [];
  comp.version += 1;
  await comp.save();
  return moved;
}

/** The per-clip attachments of a composition placed on the timeline (absolute `start`), e.g. for summaries. */
export function placedAttachments(comp) {
  const c = plain(comp);
  const { positions } = timelinePositions(c.video, c.transitions);
  return placeAttachments(c.video, positions);
}

export async function loadOwnedAsset(userId, id) {
  assertObjectId(id, 'asset id');
  const asset = await Asset.findOne({ _id: id, owner: userId });
  if (!asset) throw notFound('Asset not found');
  return asset;
}

/** A new timeline for a project, optionally pre-filled with clips in the given order. */
/** Output settings a clip-owned timeline copies from its clip (the clip editor stays the single place to set them). */
export function clipOutputSettings(clip) {
  const e = clip.editor || {};
  return {
    aspectRatio: e.aspectRatio || '9:16', resolution: e.resolution || '720p', format: e.format || 'mp4',
    captionsEnabled: e.captionsEnabled !== false, captionStyle: plain(e.captionStyle || {}), theme: plain(e.theme) || null,
  };
}

export async function createComposition(project, { title, clipIds = [], clip = null } = {}) {
  if (clip) {
    const existing = await Composition.findOne({ clip: clip._id });
    if (existing) return existing;
    clipIds = [clip._id.toString()];
  }
  const clips = clipIds.length ? await Clip.find({ _id: { $in: clipIds }, project: project._id }) : [];
  const byId = new Map(clips.map((c) => [c._id.toString(), c]));
  const video = clipIds.filter((id) => byId.has(id)).map((id) => {
    const c = byId.get(id);
    return { id: newId(), kind: 'clip', clip: c._id, in: c.start, out: c.end, layout: 'inherit', regions: [], volume: 1, muted: false, label: c.title };
  });
  if (clip) {
    return Composition.create({ owner: project.owner, project: project._id, clip: clip._id, title: title || clip.title, ...clipOutputSettings(clip), video });
  }
  const count = await Composition.countDocuments({ project: project._id, clip: null });
  return Composition.create({
    owner: project.owner, project: project._id, title: title || `Timeline ${count + 1}`,
    aspectRatio: project.settings?.aspectRatio && project.settings.aspectRatio !== 'source' ? project.settings.aspectRatio : '9:16',
    captionsEnabled: project.settings?.captionsEnabled ?? true,
    video,
  });
}

/** True when a clip-owned timeline adds anything beyond the clip itself (then the clip export renders the timeline). */
export function isExtended(comp) {
  if (!comp) return false;
  const own = comp.clip ? String(comp.clip) : null;
  const extraVideo = comp.video.some((v) => !(v.kind === 'clip' && own && String(v.clip) === own)) || comp.video.length !== 1;
  const counts = attachmentCounts(comp);
  // titles, punch-in zooms, cut-out pauses, the progress bar and the audio clean-up are all drawn by the timeline renderer too
  const more = comp.video.some((v) => (v.texts || []).length || (v.zooms || []).length || (v.cuts || []).length) || Boolean(comp.progressBar?.enabled) || Boolean(comp.audioFx?.normalize || comp.audioFx?.denoise) || Boolean(comp.look?.enabled);
  return extraVideo || more || counts.overlays > 0 || counts.audio > 0 || comp.transitions.length > 0 || comp.fadeIn > 0 || comp.fadeOut > 0;
}

/** How many overlays and audio items (music + sfx) the video items carry, old tracks included until they are migrated. */
export function attachmentCounts(comp) {
  let overlays = (comp.overlays || []).length, audio = (comp.audio || []).reduce((n, t) => n + (t.items?.length || 0), 0);
  for (const v of comp.video || []) { overlays += (v.overlays || []).length; audio += (v.music || []).length + (v.sfx || []).length; }
  return { overlays, audio };
}

/**
 * Keeps a clip's timeline in step with the clip after a clip PATCH: output settings follow the clip,
 * and items that still spanned the clip's old range follow the new range.
 */
export async function syncClipComposition(clip, { previous } = {}) {
  const comp = await Composition.findOne({ clip: clip._id });
  if (!comp) return null;
  let changed = false;
  const out = clipOutputSettings(clip);
  for (const k of ['aspectRatio', 'resolution', 'format', 'captionsEnabled']) if (comp[k] !== out[k]) { comp[k] = out[k]; changed = true; }
  if (JSON.stringify(plain(comp.captionStyle)) !== JSON.stringify(out.captionStyle)) { comp.captionStyle = out.captionStyle; changed = true; }
  if (JSON.stringify(plain(comp.theme) || null) !== JSON.stringify(out.theme)) { comp.theme = out.theme; comp.markModified('theme'); changed = true; }
  if (previous && (previous.start !== clip.start || previous.end !== clip.end)) {
    for (const v of comp.video) {
      if (v.kind === 'clip' && String(v.clip) === clip._id.toString() && Math.abs(v.in - previous.start) < 0.01 && Math.abs(v.out - previous.end) < 0.01) { v.in = clip.start; v.out = clip.end; changed = true; }
    }
  }
  if (comp.title !== clip.title && comp.video.length === 1) { comp.title = clip.title; changed = true; }
  // the clip's own item plays with the clip editor's audio settings
  const e = clip.editor || {};
  for (const v of comp.video) {
    if (!(v.kind === 'clip' && String(v.clip) === clip._id.toString())) continue;
    const vol = e.volume ?? 1, muted = e.audioEnabled === false;
    if (Math.abs((v.volume ?? 1) - vol) > 0.001 || Boolean(v.muted) !== muted) { v.volume = vol; v.muted = muted; changed = true; }
  }
  if (changed) { comp.version += 1; await comp.save(); publishEvent(comp.owner, 'composition:update', comp.toPublic()); }
  return comp;
}

/**
 * The clip's own timeline when it adds something (overlays, music, sound
 * effects, extra items, transitions, fades): then a clip export renders that
 * timeline instead of the bare clip. Null otherwise.
 */
export async function extendedClipComposition(clip) {
  let comp = await Composition.findOne({ clip: clip._id });
  if (!comp) {
    // a clip never opened in the editor still gets the defaults of a clip timeline (the progress bar)
    const project = await Project.findById(clip.project);
    if (!project) return null;
    comp = await createComposition(project, { clip });
  }
  await migrateLegacyTracks(comp);
  return isExtended(comp) ? comp : null;
}

export async function deleteClipTimeline(clipId) {
  const comp = await Composition.findOne({ clip: clipId });
  if (!comp) return;
  if (comp.preview?.storageKey) await storage.remove(comp.preview.storageKey).catch(() => {});
  await comp.deleteOne();
}

/** Checks every clip / asset an edit refers to belongs to the project (ids only; nothing is loaded into the document). */
export async function assertReferences(project, body) {
  const clipIds = new Set(), assetIds = new Set();
  // ids may be strings (request body) or ObjectIds (the stored document merged in for a partial PATCH): compare as strings
  const sid = (x) => (x == null ? null : String(x));
  const subIds = new Set();
  for (const v of body.video || []) {
    if (v.kind === 'clip') { if (!v.clip) throw badRequest(`Item ${v.id}: a clip item needs a clip id`); clipIds.add(sid(v.clip)); }
    if (v.kind === 'asset') { if (!v.asset) throw badRequest(`Item ${v.id}: an asset item needs an asset id`); assetIds.add(sid(v.asset)); }
    if (v.kind === 'source' && !project.source) throw badRequest('This project has no source video');
    for (const x of [...(v.overlays || []), ...(v.music || []), ...(v.sfx || []), ...(v.texts || []), ...(v.zooms || [])]) {
      if (x.asset) assetIds.add(sid(x.asset));
      if (subIds.has(x.id)) throw badRequest(`Item ${v.id}: attachment ids must be unique (${x.id})`);
      subIds.add(x.id);
    }
  }
  for (const o of body.overlays || []) if (o.asset) assetIds.add(sid(o.asset));
  for (const t of body.audio || []) for (const a of t.items || []) if (a.asset) assetIds.add(sid(a.asset));
  if (clipIds.size) {
    const n = await Clip.countDocuments({ _id: { $in: [...clipIds] }, project: project._id });
    if (n !== clipIds.size) throw badRequest('One of the clips does not belong to this project');
  }
  if (assetIds.size) {
    const assets = await Asset.find({ _id: { $in: [...assetIds] }, project: project._id }).select('_id kind');
    if (assets.length !== assetIds.size) throw badRequest('One of the assets does not belong to this project');
    const kinds = new Map(assets.map((a) => [a._id.toString(), a.kind]));
    for (const v of body.video || []) if (v.kind === 'asset' && kinds.get(sid(v.asset)) !== 'video') throw badRequest(`Item ${v.id}: only video assets can go on the video track`);
    for (const o of body.overlays || []) if (kinds.get(sid(o.asset)) !== 'video') throw badRequest(`Overlay ${o.id}: only video assets can be overlaid`);
    for (const v of body.video || []) for (const o of v.overlays || []) if (!['video', 'image'].includes(kinds.get(sid(o.asset)))) throw badRequest(`Overlay ${o.id} on item ${v.id}: only video and image files can be overlaid`);
    for (const v of body.video || []) for (const a of [...(v.music || []), ...(v.sfx || [])]) if (kinds.get(sid(a.asset)) === 'image') throw badRequest(`Item ${v.id}: an image cannot be used as audio`);
  }
  const ids = (body.video || []).map((v) => v.id);
  if (new Set(ids).size !== ids.length) throw badRequest('Video item ids must be unique');
  for (const t of body.transitions || []) if (!ids.includes(t.afterItemId)) throw badRequest(`Transition after unknown item ${t.afterItemId}`);
}

/** Applies a validated edit: fields are replaced, the version bumps and the preview goes stale. */
export function applyEdit(comp, body) {
  for (const k of ['title', 'aspectRatio', 'resolution', 'format', 'captionsEnabled', 'video', 'overlays', 'audio', 'transitions', 'fadeIn', 'fadeOut']) {
    if (body[k] !== undefined) comp[k] = body[k];
  }
  if (body.captionStyle) comp.captionStyle = { ...plain(comp.captionStyle), ...body.captionStyle };
  if (body.progressBar) comp.progressBar = { ...plain(comp.progressBar), ...body.progressBar };
  if (body.audioFx) comp.audioFx = { ...plain(comp.audioFx), ...body.audioFx };
  if (body.look) comp.look = { ...plain(comp.look), ...body.look };
  if (body.theme !== undefined) { comp.theme = body.theme; comp.markModified('theme'); }
  comp.version += 1;
  return comp;
}

/**
 * Resolves a composition into renderer inputs. Each item gets its own input
 * (seeked with -ss/-t), so long sources are never decoded from the start.
 */
export async function resolveForRender(comp, project, { resolution } = {}) {
  const c = plain(comp);
  if (hasLegacyTracks(c)) { c.video = attachLegacyTracks(c.video, c.transitions, c.overlays, c.audio).video; c.overlays = []; c.audio = []; }
  const src = project.source;
  const base = src?.width > 0 ? { width: src.width, height: src.height } : { width: 1920, height: 1080 };
  const frame = computeFrame(base, { aspectRatio: c.aspectRatio, resolution: resolution || c.resolution });
  const width = frame.width, height = frame.height;
  const opts = { aspectRatio: c.aspectRatio, resolution: resolution || c.resolution };
  const display = resolveDisplay(project);

  const inputs = [], inputRanges = [];
  const addInput = (path, ss, t) => { inputs.push(path); inputRanges.push({ ss, t }); return inputs.length - 1; };
  const assetIds = new Set();
  for (const v of c.video) {
    if (v.asset) assetIds.add(String(v.asset));
    for (const x of [...(v.overlays || []), ...(v.music || []), ...(v.sfx || [])]) assetIds.add(String(x.asset));
  }
  const assets = new Map((await Asset.find({ _id: { $in: [...assetIds] }, project: project._id })).map((a) => [a._id.toString(), a]));
  const clipIds = c.video.filter((v) => v.kind === 'clip' && v.clip).map((v) => String(v.clip));
  const clips = new Map((await Clip.find({ _id: { $in: clipIds }, project: project._id })).map((x) => [x._id.toString(), x]));
  const assetOf = (id, what) => { const a = assets.get(String(id)); if (!a) throw new ProcessingError(`${what}: asset is missing (deleted?)`, { code: 'ASSET_MISSING' }); return a; };

  const items = [];
  const captionSets = [];
  // one entry per video item that renders: where its first and last piece sit in `items` (a clip with cut-out pauses is several pieces)
  const hosts = [];
  for (const v of c.video) {
    const dur = itemDuration(v);
    if (!(dur > 0.05)) continue;
    const pieces = keepRanges(v);
    const first = items.length;
    // the last piece keeps the item's id, so a transition "after this item" still leads into the next one
    const pieceId = (k) => (k === pieces.length - 1 ? v.id : `${v.id}~${k}`);
    if (v.kind === 'asset') {
      const a = assetOf(v.asset, `Item "${v.label || v.id}"`);
      if (a.kind !== 'video') throw new ProcessingError(`Item "${v.label || v.id}" is not a video asset`, { code: 'BAD_ITEM' });
      const layoutName = LAYOUTS.includes(v.layout) ? v.layout : 'fill';
      const layout = computeLayout({ width: a.width, height: a.height }, { ...opts, layout: layoutName, regions: v.regions || [] });
      pieces.forEach((r, k) => {
        const len = Math.round((r.out - r.in) * 1000) / 1000;
        items.push({ id: pieceId(k), inputIndex: addInput(storage.resolve(a.storageKey), r.in, len), in: 0, out: len, hasAudio: a.hasAudio, volume: v.volume ?? 1, muted: v.muted, layout, segments: null });
        captionSets.push([]);
      });
      hosts.push({ item: v, first, last: items.length - 1 });
      continue;
    }
    if (!src?.storageKey) throw new ProcessingError('The project has no source video', { code: 'NO_SOURCE' });
    let framing, captions;
    if (v.kind === 'clip') {
      const clip = clips.get(String(v.clip));
      if (!clip) throw new ProcessingError(`Item "${v.label || v.id}": the clip was deleted`, { code: 'CLIP_MISSING' });
      framing = plain(clip.framing) || { layout: 'fill', regions: [], segments: [] };
      captions = plain(clip.captions) || [];
    } else {
      framing = { layout: 'fill', regions: [], segments: [] };
      captions = (project.transcript?.segments || []).map((s) => plain(s));
    }
    if (LAYOUTS.includes(v.layout)) framing = { layout: v.layout, regions: v.regions || [], segments: [] };
    pieces.forEach((r, k) => {
      const len = Math.round((r.out - r.in) * 1000) / 1000;
      const plan = renderPlan(base, framing, { ...opts, start: r.in, end: r.out, focusX: 0.5, focusY: 0.5 });
      items.push({ id: pieceId(k), inputIndex: addInput(storage.resolve(src.storageKey), r.in, len), in: 0, out: len, hasAudio: Boolean(src.hasAudio), volume: v.volume ?? 1, muted: v.muted, layout: plan.layout, segments: plan.segments });
      captionSets.push(c.captionsEnabled ? applyDisplay(captionsRelativeTo(captions, r.in, r.out), display) : []);
    });
    hosts.push({ item: v, first, last: items.length - 1 });
  }
  if (!items.length) throw new ProcessingError('The timeline has no video items', { code: 'EMPTY_TIMELINE' });
  const { positions, duration } = timelinePositions(items, c.transitions);
  const captions = [];
  positions.forEach((p, i) => captions.push(...shiftCaptions(captionSets[i], p.start)));

  // per-clip overlays / music / sfx / titles / zooms -> timeline-absolute placements (clamped to their own clip).
  // Their times are counted with the cut-out pauses still in, as the editor shows them, so they are first moved to where that moment lands once the pauses are gone.
  const hostPositions = hosts.map((h) => { const start = positions[h.first].start, end = positions[h.last].end; return { id: h.item.id, start, end, duration: Math.round((end - start) * 1000) / 1000 }; });
  const hostItems = hosts.map(({ item: v }) => {
    if (!(v.cuts || []).length) return v;
    const squeeze = (x) => { const at = cutTime(v, x.at || 0), end = cutTime(v, (x.at || 0) + itemDuration(x)); return { ...x, at, out: Math.round(((x.in ?? 0) + Math.max(0, end - at)) * 1000) / 1000 }; };
    const shift = (x) => ({ ...x, at: cutTime(v, x.at || 0) }); // music keeps playing across a cut
    return { ...v, overlays: (v.overlays || []).map(squeeze), texts: (v.texts || []).map(squeeze), zooms: (v.zooms || []).map(squeeze), music: (v.music || []).map(shift), sfx: (v.sfx || []).map(shift) };
  });
  const placed = placeAttachments(hostItems, hostPositions);
  const overlays = placed.overlays.filter((o) => o.start < duration).map((o) => {
    const a = assetOf(o.asset, `Overlay "${o.label || o.id}"`);
    const dur = Math.min(itemDuration(o), duration - o.start);
    const still = a.kind === 'image';
    const inputIndex = addInput(storage.resolve(a.storageKey), still ? 0 : o.in, dur);
    if (still) inputRanges[inputIndex].loop = true;
    return { inputIndex, in: 0, out: dur, start: o.start, box: o.box, opacity: o.opacity, hasAudio: !still && a.hasAudio, muted: o.muted, volume: o.volume, inEffect: o.inEffect, inDuration: o.inDuration, outEffect: o.outEffect, outDuration: o.outDuration };
  });
  // an overlay can hide the captions while it is on screen
  const hiddenSpans = placed.overlays.filter((o) => o.hideCaptions && o.start < duration).map((o) => [o.start, Math.min(duration, o.start + itemDuration(o))]);
  const shownCaptions = hideCaptionsDuring(captions, hiddenSpans);
  const audio = [];
  for (const m of placed.audio) {
    if (m.start >= duration || m.muted) continue;
    const a = assetOf(m.asset, `${m.track === 'sfx' ? 'Sound effect' : 'Music'} "${m.label || m.id}"`);
    const dur = Math.min(itemDuration(m), duration - m.start);
    audio.push({ inputIndex: addInput(storage.resolve(a.storageKey), m.in, dur), in: 0, out: dur, start: m.start, volume: m.volume, fadeIn: m.fadeIn, fadeOut: m.fadeOut, muted: false, hasAudio: a.hasAudio, track: m.track });
  }
  const texts = placed.texts.filter((t) => t.start < duration && String(t.text || '').trim()).map((t) => ({ ...t, end: Math.min(duration, t.start + itemDuration(t)) }));
  const zooms = placed.zooms.filter((z) => z.start < duration).map((z) => ({ start: z.start, in: 0, out: Math.min(itemDuration(z), duration - z.start), amount: z.amount ?? 0.15 }));
  return { width, height, inputs, inputRanges, items, overlays, audio, captions: shownCaptions, texts, zooms, progressBar: c.progressBar || null, audioFx: c.audioFx || null, look: c.look?.enabled ? plain(c.look) : null, positions, duration, transitions: c.transitions, fadeIn: c.fadeIn, fadeOut: c.fadeOut, captionStyle: plain(comp.captionStyle), captionsEnabled: c.captionsEnabled, format: c.format, theme: c.theme || null };
}

export async function startCompositionPreview(comp) {
  if (!comp.video?.length) throw conflict('Add at least one video item before rendering a preview');
  const active = await Export.findOne({ composition: comp._id, status: { $in: ['queued', 'processing'] } }).select('_id');
  if (active) throw conflict('An export of this timeline is running; wait for it to finish');
  const job = await createJob({ owner: comp.owner, project: comp.project, type: 'composition-preview', payload: { compositionId: comp._id.toString(), version: comp.version }, queueName: 'render' });
  comp.preview = { ...plain(comp.preview), status: 'queued', error: undefined };
  await comp.save();
  await enqueue('render', 'composition-preview', job);
  publishEvent(comp.owner, 'composition:update', comp.toPublic());
  return job;
}

export async function createCompositionExport(comp) {
  if (!comp.video?.length) throw conflict('Add at least one video item before exporting');
  const inFlight = await Export.findOne({ composition: comp._id, status: { $in: ['queued', 'processing'] } });
  if (inFlight) throw conflict('An export for this timeline is already in progress', { exportId: inFlight._id.toString() });
  const settings = { timeline: true, version: comp.version, editor: { aspectRatio: comp.aspectRatio, resolution: comp.resolution, format: comp.format, captionsEnabled: comp.captionsEnabled }, items: comp.video.length, transitions: comp.transitions.length };
  const exp = await Export.create({ owner: comp.owner, project: comp.project, composition: comp._id, clip: comp.clip || undefined, status: 'queued', clipTitle: comp.title, settings });
  const job = await createJob({ owner: comp.owner, project: comp.project, type: 'composition-export', payload: { exportId: exp._id.toString(), compositionId: comp._id.toString() }, queueName: 'render' });
  exp.job = job._id;
  await exp.save();
  await enqueue('render', 'composition-export', job);
  publishEvent(exp.owner, 'export:update', exp.toPublic());
  return exp;
}

/** Removes a project's assets and timelines (used when a project is deleted). */
export async function deleteProjectTimelines(projectId) {
  await Promise.all([Asset.deleteMany({ project: projectId }), Composition.deleteMany({ project: projectId })]);
  await storage.removeDir(keys.assetDir(projectId.toString())).catch(() => {});
}

/** Human summary for the exports list. */
export function compositionSummary(comp) {
  const { duration } = timelinePositions(comp.video, comp.transitions);
  const counts = attachmentCounts(comp);
  return { duration, items: comp.video.length, overlays: counts.overlays, audioItems: counts.audio, transitions: comp.transitions.length };
}
