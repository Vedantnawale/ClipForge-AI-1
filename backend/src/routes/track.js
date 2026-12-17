import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { AnalyticsEvent, EVENT_TYPES } from '../models/index.js';
import { asyncHandler } from '../lib/errors.js';
import { userIdFromRequest } from '../middleware/auth.js';
import { trackLimiter } from '../middleware/rateLimit.js';
import { visitSource, parseUserAgent, visitorPlace, cleanPath, cleanId } from '../lib/analytics.js';

/**
 * Collects page views, page leaves and feature uses from the web app for the
 * admin panel. Open to everyone (a visitor is not signed in yet), so it is
 * rate limited, takes small batches only and always answers 204: a tracking
 * problem must never show up in the app.
 */
const router = Router();

const eventSchema = z.object({
  type: z.enum(EVENT_TYPES),
  name: z.string().max(80).optional(),
  path: z.string().max(400).optional(),
  duration: z.number().min(0).max(24 * 3600).optional(),
  referrer: z.string().max(1000).optional(),
  utmSource: z.string().max(80).optional(),
  utmMedium: z.string().max(80).optional(),
  utmCampaign: z.string().max(80).optional(),
});
const bodySchema = z.object({ visitor: z.string().max(40), session: z.string().max(40), events: z.array(eventSchema).min(1).max(20) });

router.post('/', trackLimiter, asyncHandler(async (req, res) => {
  res.status(204).end();
  if (!config.ANALYTICS_ENABLED) return;
  // sendBeacon posts text/plain, so the body may arrive as a string
  let raw = req.body;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return; } }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return;
  const visitor = cleanId(parsed.data.visitor), session = cleanId(parsed.data.session);
  if (!visitor || !session) return;
  const ua = parseUserAgent(req.headers['user-agent']);
  if (ua.device === 'bot') return;
  const place = await visitorPlace(req, config.GEOIP_DB);
  const user = userIdFromRequest(req);
  const docs = parsed.data.events.map((e) => {
    const from = e.type === 'pageview' && (e.referrer || e.utmSource) ? visitSource({ referrer: e.referrer, utmSource: e.utmSource, ownHost: req.headers.origin ? new URL(req.headers.origin).host : req.headers.host }) : null;
    return {
      type: e.type, name: e.name?.trim() || undefined, path: cleanPath(e.path), visitor, session, user,
      source: from?.source, referrer: from?.referrer || undefined, utmMedium: e.utmMedium?.trim() || undefined, utmCampaign: e.utmCampaign?.trim() || undefined,
      country: place.country || undefined, city: place.city || undefined, ...ua,
      duration: e.type === 'leave' ? Math.round((e.duration || 0) * 10) / 10 : undefined,
    };
  });
  await AnalyticsEvent.insertMany(docs, { ordered: false }).catch(() => {});
}));

export default router;
