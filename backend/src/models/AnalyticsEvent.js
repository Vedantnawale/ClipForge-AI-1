import mongoose from 'mongoose';
import { config } from '../config/env.js';

/**
 * One thing a visitor did, for the admin panel's analytics: a page view, a
 * page leave (with the time spent) or a feature use. No IP address and no
 * full user-agent is stored: the request is reduced to a country / city, a
 * device class, a browser and an operating system before it is saved.
 */
export const EVENT_TYPES = ['pageview', 'leave', 'feature'];

const eventSchema = new mongoose.Schema(
  {
    type: { type: String, enum: EVENT_TYPES, required: true },
    name: { type: String, maxlength: 80 }, // feature name
    path: { type: String, maxlength: 200 }, // page path with ids replaced by ":id"
    visitor: { type: String, required: true, maxlength: 40, index: true }, // random id kept in the browser
    session: { type: String, required: true, maxlength: 40 },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    source: { type: String, maxlength: 80 }, // where the visit came from: utm_source, a known site, a host, or "direct"
    referrer: { type: String, maxlength: 200 }, // host + path of the page that linked here (no query string)
    utmMedium: { type: String, maxlength: 80 },
    utmCampaign: { type: String, maxlength: 80 },
    country: { type: String, maxlength: 2 },
    city: { type: String, maxlength: 80 },
    device: { type: String, enum: ['mobile', 'tablet', 'desktop', 'bot', 'unknown'], default: 'unknown' },
    browser: { type: String, maxlength: 30 },
    os: { type: String, maxlength: 30 },
    duration: { type: Number, min: 0 }, // seconds on the page (leave events)
    at: { type: Date, default: Date.now },
  },
  { versionKey: false },
);
// events delete themselves after ANALYTICS_RETENTION_DAYS (changing the number later needs this index dropped once)
eventSchema.index({ at: 1 }, { expireAfterSeconds: config.ANALYTICS_RETENTION_DAYS * 24 * 3600 });
eventSchema.index({ type: 1, at: 1 });
eventSchema.index({ session: 1, at: 1 });

export const AnalyticsEvent = mongoose.model('AnalyticsEvent', eventSchema);
