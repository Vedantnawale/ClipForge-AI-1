import { Router } from 'express';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { config } from '../config/env.js';
import { dbState } from '../config/db.js';
import { pingRedis } from '../config/redis.js';
import { requireAuth, requireAdmin, isAdmin } from '../middleware/auth.js';
import { asyncHandler, notFound, badRequest } from '../lib/errors.js';
import { User, Project, Clip, Export, Composition, ProcessingJob, AnalyticsEvent } from '../models/index.js';
import { ffmpegCapabilities } from '../lib/ffmpeg.js';
import { aiHealth } from '../ai/transcription/client.js';
import { getQueues } from '../queues/index.js';
import { spread } from '../lib/analytics.js';

/**
 * Read-only reports for the admin panel (a separate web app in /admin):
 * users, processing work, storage, system state and visitor analytics.
 * Every route needs a signed-in admin.
 */
const router = Router();
router.use(requireAuth, requireAdmin);

const rangeQuery = z.object({ days: z.coerce.number().int().min(1).max(730).default(30), tz: z.string().max(60).default('UTC') });
function range(req) {
  const { days, tz } = rangeQuery.parse(req.query);
  let timezone = 'UTC';
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); timezone = tz; } catch { /* unknown zone: UTC */ }
  return { days, timezone, since: new Date(Date.now() - days * 24 * 3600 * 1000) };
}
const day = (field, timezone) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone } });
const countBy = async (Model, match, key) => Object.fromEntries((await Model.aggregate([{ $match: match }, { $group: { _id: key, n: { $sum: 1 } } }])).map((r) => [String(r._id ?? 'none'), r.n]));
const sid = (v) => (v ? String(v) : '');

/* ------------------------------ storage ------------------------------ */

async function dirSize(dir) {
  let total = 0;
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) total += (await fsp.stat(p).catch(() => ({ size: 0 }))).size;
  }
  return total;
}
const STORAGE_PARTS = { sources: 'sources', previews: 'previews', exports: 'exports', assets: 'assets' };
let storageCache = null;
/** Disk used by each project, read from the media folder (kept for a minute: walking the folder is slow). */
async function storageReport() {
  if (storageCache && Date.now() - storageCache.at < 60_000) return storageCache.data;
  const projects = await Project.find({}, { title: 1, owner: 1, createdAt: 1 }).lean();
  const rows = [];
  for (const p of projects) {
    const parts = {};
    for (const [name, folder] of Object.entries(STORAGE_PARTS)) parts[name] = await dirSize(path.join(config.mediaDir, folder, p._id.toString()));
    rows.push({ id: p._id.toString(), title: p.title, owner: sid(p.owner), createdAt: p.createdAt, ...parts, total: Object.values(parts).reduce((a, b) => a + b, 0) });
  }
  const known = rows.reduce((a, r) => a + r.total, 0);
  const all = await dirSize(config.mediaDir);
  let disk = null;
  try { const s = await fsp.statfs(config.mediaDir); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch { /* statfs missing on this platform */ }
  const data = { projects: rows.sort((a, b) => b.total - a.total), total: all, other: Math.max(0, all - known), disk };
  storageCache = { at: Date.now(), data };
  return data;
}

/* ------------------------------- routes ------------------------------- */

router.get('/me', (req, res) => res.json({ user: { ...req.user.toPublic(), isAdmin: isAdmin(req.user) } }));

router.get('/overview', asyncHandler(async (req, res) => {
  const { since, timezone, days } = range(req);
  const [users, projects, clips, exportsDone, newUsers, signups, pageviews, visitors, jobs, storage] = await Promise.all([
    User.countDocuments(), Project.countDocuments(), Clip.countDocuments(), Export.countDocuments({ status: 'completed' }),
    User.countDocuments({ createdAt: { $gte: since } }),
    User.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: day('$createdAt', timezone), n: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    AnalyticsEvent.countDocuments({ type: 'pageview', at: { $gte: since } }),
    AnalyticsEvent.distinct('visitor', { type: 'pageview', at: { $gte: since } }),
    countBy(ProcessingJob, { createdAt: { $gte: since } }, '$status'),
    storageReport(),
  ]);
  res.json({ days, totals: { users, projects, clips, exports: exportsDone, storageBytes: storage.total }, period: { newUsers, pageviews, visitors: visitors.length, jobs }, signupsByDay: signups.map((r) => ({ day: r._id, count: r.n })) });
}));

router.get('/users', asyncHandler(async (_req, res) => {
  const [users, projects, clips, exps, seen, storage] = await Promise.all([
    User.find().sort({ createdAt: -1 }).limit(2000),
    countBy(Project, {}, '$owner'), countBy(Clip, {}, '$owner'), countBy(Export, { status: 'completed' }, '$owner'),
    AnalyticsEvent.aggregate([{ $match: { user: { $ne: null } } }, { $group: { _id: '$user', at: { $max: '$at' } } }]),
    storageReport(),
  ]);
  const lastSeen = new Map(seen.map((r) => [sid(r._id), r.at]));
  const bytes = new Map();
  for (const p of storage.projects) bytes.set(p.owner, (bytes.get(p.owner) || 0) + p.total);
  res.json({
    users: users.map((u) => {
      const id = u._id.toString();
      return { id, email: u.email, displayName: u.displayName, role: isAdmin(u) ? 'admin' : 'user', createdAt: u.createdAt, lastSeen: lastSeen.get(id) || null, projects: projects[id] || 0, clips: clips[id] || 0, exports: exps[id] || 0, storageBytes: bytes.get(id) || 0 };
    }),
  });
}));

const roleBody = z.object({ role: z.enum(['user', 'admin']) });
router.patch('/users/:userId/role', asyncHandler(async (req, res) => {
  const { role } = roleBody.parse(req.body);
  if (!/^[0-9a-f]{24}$/i.test(req.params.userId)) throw notFound('User not found');
  const user = await User.findById(req.params.userId);
  if (!user) throw notFound('User not found');
  if (user._id.equals(req.user._id) && role !== 'admin') throw badRequest('You cannot remove your own admin role');
  user.role = role;
  await user.save();
  res.json({ user: { id: user._id.toString(), role: isAdmin(user) ? 'admin' : 'user' } });
}));

router.get('/jobs', asyncHandler(async (req, res) => {
  const { since, timezone, days } = range(req);
  const jobs = await ProcessingJob.find({ createdAt: { $gte: since } }, { type: 1, status: 1, startedAt: 1, finishedAt: 1, createdAt: 1 }).lean();
  const byType = {};
  for (const j of jobs) {
    const t = (byType[j.type] ||= { type: j.type, total: 0, completed: 0, failed: 0, cancelled: 0, running: 0, seconds: [] });
    t.total += 1;
    if (j.status === 'completed') { t.completed += 1; if (j.startedAt && j.finishedAt) t.seconds.push((j.finishedAt - j.startedAt) / 1000); }
    else if (j.status === 'failed') t.failed += 1;
    else if (j.status === 'cancelled') t.cancelled += 1;
    else t.running += 1;
  }
  const types = Object.values(byType).map(({ seconds, ...t }) => { const s = spread(seconds); return { ...t, medianSeconds: s.median, p95Seconds: s.p95, maxSeconds: s.max }; }).sort((a, b) => b.total - a.total);
  const [byDay, failures, exportsByStatus] = await Promise.all([
    ProcessingJob.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: { day: day('$createdAt', timezone), status: '$status' }, n: { $sum: 1 } } }, { $sort: { '_id.day': 1 } }]),
    ProcessingJob.find({ status: 'failed' }).sort({ updatedAt: -1 }).limit(15).populate('owner', 'email').populate('project', 'title').lean(),
    countBy(Export, { createdAt: { $gte: since } }, '$status'),
  ]);
  const dayMap = new Map();
  for (const r of byDay) { const d = dayMap.get(r._id.day) || { day: r._id.day, completed: 0, failed: 0, other: 0 }; d[r._id.status === 'completed' ? 'completed' : r._id.status === 'failed' ? 'failed' : 'other'] += r.n; dayMap.set(r._id.day, d); }
  res.json({
    days, total: jobs.length, types, byDay: [...dayMap.values()], exports: exportsByStatus,
    failures: failures.map((j) => ({ id: j._id.toString(), type: j.type, at: j.finishedAt || j.updatedAt, stage: j.stage || '', message: String(j.error?.message || '').slice(0, 300), user: j.owner?.email || '', project: j.project?.title || '' })),
  });
}));

router.get('/storage', asyncHandler(async (_req, res) => {
  const storage = await storageReport();
  const users = new Map((await User.find({}, { email: 1, displayName: 1 }).lean()).map((u) => [u._id.toString(), u]));
  const byUser = new Map();
  for (const p of storage.projects) { const r = byUser.get(p.owner) || { id: p.owner, email: users.get(p.owner)?.email || '(deleted user)', projects: 0, total: 0 }; r.projects += 1; r.total += p.total; byUser.set(p.owner, r); }
  res.json({ ...storage, projects: storage.projects.map((p) => ({ ...p, ownerEmail: users.get(p.owner)?.email || '' })), users: [...byUser.values()].sort((a, b) => b.total - a.total) });
}));

router.get('/system', asyncHandler(async (_req, res) => {
  const [redis, ffmpeg, ai, events] = await Promise.all([pingRedis(), ffmpegCapabilities(), aiHealth(), AnalyticsEvent.estimatedDocumentCount()]);
  const queues = {};
  for (const [name, q] of Object.entries(getQueues())) queues[name] = await q.getJobCounts('waiting', 'active', 'delayed', 'failed').catch(() => null);
  const mem = process.memoryUsage();
  const storage = await storageReport();
  res.json({
    services: { backend: 'running', mongo: dbState(), redis: redis ? 'connected' : 'unreachable', ffmpeg: ffmpeg.available ? 'available' : 'missing', aiService: ai?.ok ? 'running' : 'unreachable' },
    ai: ai?.ok ? { model: ai.model, device: ai.device, modelLoaded: Boolean(ai.model_loaded) } : null,
    queues,
    process: { uptimeSeconds: Math.round(process.uptime()), memoryBytes: mem.rss, node: process.version, env: config.NODE_ENV },
    machine: { cores: os.cpus().length, load: os.loadavg().map((n) => Math.round(n * 100) / 100), memoryTotal: os.totalmem(), memoryFree: os.freemem() },
    disk: storage.disk, mediaBytes: storage.total,
    analytics: { enabled: config.ANALYTICS_ENABLED, events, retentionDays: config.ANALYTICS_RETENTION_DAYS, location: config.GEOIP_DB ? 'GeoIP file' : 'proxy headers (Cloudflare / Vercel) only' },
  });
}));

router.get('/analytics', asyncHandler(async (req, res) => {
  const { since, timezone, days } = range(req);
  const views = { type: 'pageview', at: { $gte: since } };
  const visitorsBy = (field, limit = 12, extra = {}) => AnalyticsEvent.aggregate([
    { $match: { ...views, ...extra } }, { $group: { _id: { k: field, v: '$visitor' } } }, { $group: { _id: '$_id.k', visitors: { $sum: 1 } } }, { $sort: { visitors: -1 } }, { $limit: limit },
  ]).then((rows) => rows.map((r) => ({ name: r._id || 'Unknown', visitors: r.visitors })));
  const [pageviews, visitors, sessions, byDay, sources, referrers, campaigns, countries, cities, devices, browsers, systems, pages, times, exits, featureEvents] = await Promise.all([
    AnalyticsEvent.countDocuments(views),
    AnalyticsEvent.distinct('visitor', views),
    AnalyticsEvent.distinct('session', views),
    AnalyticsEvent.aggregate([{ $match: views }, { $group: { _id: day('$at', timezone), pageviews: { $sum: 1 }, v: { $addToSet: '$visitor' } } }, { $project: { pageviews: 1, visitors: { $size: '$v' } } }, { $sort: { _id: 1 } }]),
    AnalyticsEvent.aggregate([{ $match: { ...views, source: { $exists: true } } }, { $group: { _id: '$source', visits: { $sum: 1 }, v: { $addToSet: '$visitor' } } }, { $project: { visits: 1, visitors: { $size: '$v' } } }, { $sort: { visits: -1 } }, { $limit: 15 }]),
    AnalyticsEvent.aggregate([{ $match: { ...views, referrer: { $exists: true, $ne: '' } } }, { $group: { _id: '$referrer', visits: { $sum: 1 } } }, { $sort: { visits: -1 } }, { $limit: 15 }]),
    AnalyticsEvent.aggregate([{ $match: { ...views, utmCampaign: { $exists: true } } }, { $group: { _id: { c: '$utmCampaign', m: '$utmMedium', s: '$source' }, visits: { $sum: 1 } } }, { $sort: { visits: -1 } }, { $limit: 15 }]),
    visitorsBy('$country', 20), visitorsBy({ $concat: ['$city', ', ', '$country'] }, 15, { city: { $exists: true, $ne: '' } }),
    visitorsBy('$device'), visitorsBy('$browser'), visitorsBy('$os'),
    AnalyticsEvent.aggregate([{ $match: views }, { $group: { _id: '$path', views: { $sum: 1 }, v: { $addToSet: '$visitor' } } }, { $project: { views: 1, visitors: { $size: '$v' } } }, { $sort: { views: -1 } }, { $limit: 25 }]),
    AnalyticsEvent.aggregate([{ $match: { type: 'leave', at: { $gte: since }, duration: { $gt: 0 } } }, { $group: { _id: '$path', seconds: { $avg: '$duration' } } }]),
    AnalyticsEvent.aggregate([{ $match: views }, { $sort: { at: 1 } }, { $group: { _id: '$session', last: { $last: '$path' } } }, { $group: { _id: '$last', exits: { $sum: 1 } } }]),
    AnalyticsEvent.aggregate([{ $match: { type: 'feature', at: { $gte: since } } }, { $group: { _id: '$name', uses: { $sum: 1 }, u: { $addToSet: '$visitor' } } }, { $project: { uses: 1, people: { $size: '$u' } } }, { $sort: { uses: -1 } }, { $limit: 30 }]),
  ]);
  const timeBy = new Map(times.map((t) => [t._id, t.seconds])), exitBy = new Map(exits.map((e) => [e._id, e.exits]));

  // funnel: visitors in the period, then the accounts created in it and how far those got
  const newUsers = (await User.find({ createdAt: { $gte: since } }, { _id: 1 }).lean()).map((u) => u._id);
  const [uploaded, clipped, exported] = await Promise.all([
    Project.distinct('owner', { owner: { $in: newUsers }, 'source.storageKey': { $exists: true, $ne: null } }),
    Clip.distinct('owner', { owner: { $in: newUsers } }),
    Export.distinct('owner', { owner: { $in: newUsers }, status: 'completed' }),
  ]);

  // what the saved clips use (all time): read from the clips and their timelines, not from tracking
  const [clipTotal, captionsOn, clipTimelines] = await Promise.all([
    Clip.countDocuments(), Clip.countDocuments({ 'editor.captionsEnabled': { $ne: false } }),
    Composition.find({ clip: { $ne: null } }, { 'video.texts.id': 1, 'video.zooms.id': 1, 'video.cuts.start': 1, 'video.overlays.id': 1, 'video.music.id': 1, 'video.sfx.id': 1, progressBar: 1, audioFx: 1, clip: 1 }).lean(),
  ]);
  const has = (fn) => clipTimelines.filter(fn).length;
  const any = (key) => (c) => (c.video || []).some((v) => (v[key] || []).length);
  const saved = [
    { name: 'Captions', clips: captionsOn }, { name: 'Titles', clips: has(any('texts')) }, { name: 'Zoom', clips: has(any('zooms')) }, { name: 'Pauses cut', clips: has(any('cuts')) },
    { name: 'Overlays', clips: has(any('overlays')) }, { name: 'Music', clips: has(any('music')) }, { name: 'Sound effects', clips: has(any('sfx')) },
    { name: 'Progress bar', clips: has((c) => c.progressBar?.enabled) }, { name: 'Sound clean-up', clips: has((c) => c.audioFx?.ducking || c.audioFx?.normalize || c.audioFx?.denoise) },
  ];

  res.json({
    days,
    totals: { pageviews, visitors: visitors.length, sessions: sessions.length },
    byDay: byDay.map((r) => ({ day: r._id, pageviews: r.pageviews, visitors: r.visitors })),
    sources: sources.map((r) => ({ name: r._id, visits: r.visits, visitors: r.visitors })),
    referrers: referrers.map((r) => ({ name: r._id, visits: r.visits })),
    campaigns: campaigns.map((r) => ({ campaign: r._id.c, medium: r._id.m || '', source: r._id.s || '', visits: r.visits })),
    countries, cities, devices, browsers, systems,
    pages: pages.map((p) => ({ path: p._id, views: p.views, visitors: p.visitors, avgSeconds: Math.round(timeBy.get(p._id) || 0), exits: exitBy.get(p._id) || 0 })),
    funnel: [
      { step: 'Visited', count: visitors.length }, { step: 'Signed up', count: newUsers.length }, { step: 'Added a video', count: uploaded.length },
      { step: 'Got clips', count: clipped.length }, { step: 'Exported a clip', count: exported.length },
    ],
    features: { clipTotal, saved, used: featureEvents.map((f) => ({ name: f._id, uses: f.uses, people: f.people })) },
  });
}));

export default router;
