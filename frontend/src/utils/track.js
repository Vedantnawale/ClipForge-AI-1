/**
 * Anonymous usage tracking for the admin panel's analytics: page views, time
 * on a page and a few editor actions. A random id kept in this browser stands
 * for the visitor (no name, no email); the server stores no IP address. Set
 * VITE_ANALYTICS=off to send nothing, and nothing is sent when the browser
 * asks not to be tracked.
 */
const ENDPOINT = `${import.meta.env.VITE_API_BASE || '/api/v1'}/track`;
const OFF = import.meta.env.VITE_ANALYTICS === 'off' || (typeof navigator !== 'undefined' && (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true));

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
function stored(store, key) {
  try {
    let v = store.getItem(key);
    if (!v) { v = randomId(); store.setItem(key, v); }
    return v;
  } catch { return randomId(); }
}
const visitor = () => stored(localStorage, 'clipforge.visitor');
const session = () => stored(sessionStorage, 'clipforge.session');

function send(events) {
  if (OFF || !events.length) return;
  const body = JSON.stringify({ visitor: visitor(), session: session(), events });
  try {
    // sendBeacon still goes out while the page is closing; it posts as text/plain, which the server accepts
    if (navigator.sendBeacon?.(ENDPOINT, body)) return;
    fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true, credentials: 'include' }).catch(() => {});
  } catch { /* tracking never breaks the app */ }
}

let current = null; // { path, since }
let landed = false;

function leave() {
  if (!current || !current.since) { current = null; return; }
  const duration = (Date.now() - current.since) / 1000;
  if (duration >= 1) send([{ type: 'leave', path: current.path, duration: Math.min(duration, 6 * 3600) }]);
  current = null;
}

/** Call on every route change. The first page of a visit also carries where the visitor came from. */
export function trackPage(path) {
  if (OFF || current?.path === path) return;
  leave();
  const event = { type: 'pageview', path };
  let first = false;
  try { first = !landed && !sessionStorage.getItem('clipforge.landed'); sessionStorage.setItem('clipforge.landed', '1'); } catch { first = !landed; }
  landed = true;
  if (first) {
    const q = new URLSearchParams(window.location.search);
    event.referrer = document.referrer || '';
    for (const [key, field] of [['utm_source', 'utmSource'], ['utm_medium', 'utmMedium'], ['utm_campaign', 'utmCampaign']]) if (q.get(key)) event[field] = q.get(key).slice(0, 80);
  }
  current = { path, since: Date.now() };
  send([event]);
}

/** Records that a feature was used, e.g. trackFeature('spell-check'). */
export function trackFeature(name) {
  send([{ type: 'feature', name, path: window.location.pathname }]);
}

if (typeof window !== 'undefined' && !OFF) {
  // time on the last page: sent when the tab is hidden or closed, and counted again from when it comes back
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { const path = current?.path; leave(); if (path) current = { path, since: 0 }; }
    else if (current && !current.since) current.since = Date.now();
  });
}
