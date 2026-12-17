/**
 * Helpers that turn a tracking request into the few plain facts the admin
 * panel reports: where the visit came from, roughly where the visitor is and
 * what they are using. Nothing here keeps the IP address or the raw
 * user-agent.
 */

/** Sites that send visitors, by a fragment of their host name. */
const KNOWN_SOURCES = [
  ['google.', 'Google'], ['bing.com', 'Bing'], ['duckduckgo.com', 'DuckDuckGo'], ['yahoo.', 'Yahoo'],
  ['youtube.com', 'YouTube'], ['youtu.be', 'YouTube'], ['instagram.com', 'Instagram'], ['facebook.com', 'Facebook'], ['fb.com', 'Facebook'],
  ['t.co', 'X (Twitter)'], ['twitter.com', 'X (Twitter)'], ['x.com', 'X (Twitter)'], ['linkedin.com', 'LinkedIn'], ['lnkd.in', 'LinkedIn'],
  ['whatsapp.com', 'WhatsApp'], ['wa.me', 'WhatsApp'], ['t.me', 'Telegram'], ['telegram.org', 'Telegram'], ['reddit.com', 'Reddit'],
  ['github.com', 'GitHub'], ['producthunt.com', 'Product Hunt'], ['chatgpt.com', 'ChatGPT'], ['claude.ai', 'Claude'],
];

const clip = (s, n) => String(s ?? '').trim().slice(0, n);

/**
 * Where a visit came from. `utm_source` wins (a link the owner tagged), then
 * the referring site; a referrer on the site's own host, or none, is "direct".
 * Returns `{ source, referrer }`; `referrer` is host + path without the query.
 */
export function visitSource({ referrer, utmSource, ownHost } = {}) {
  let host = '', where = '';
  try {
    const u = new URL(String(referrer || ''));
    host = u.hostname.replace(/^www\./, '').toLowerCase();
    where = clip(host + (u.pathname === '/' ? '' : u.pathname), 200);
  } catch { /* no or broken referrer */ }
  const own = String(ownHost || '').replace(/^www\./, '').replace(/:\d+$/, '').toLowerCase();
  const internal = host && own && host === own;
  const tagged = clip(utmSource, 80);
  if (tagged) return { source: tagged.toLowerCase(), referrer: internal ? '' : where };
  if (!host || internal) return { source: 'direct', referrer: '' };
  const known = KNOWN_SOURCES.find(([frag]) => host === frag || host.endsWith(`.${frag}`) || (frag.endsWith('.') && (host.startsWith(frag) || host.includes(`.${frag}`))));
  return { source: known ? known[1] : host, referrer: where };
}

/** Device class, browser and operating system from a user-agent string. */
export function parseUserAgent(ua = '') {
  const s = String(ua);
  if (!s) return { device: 'unknown', browser: 'Unknown', os: 'Unknown' };
  if (/bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl|wget|python-requests|axios|node-fetch/i.test(s)) return { device: 'bot', browser: 'Bot', os: 'Unknown' };
  const os = /Windows NT/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iOS' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /CrOS/.test(s) ? 'ChromeOS' : /Linux/.test(s) ? 'Linux' : 'Other';
  const browser = /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser\//.test(s) ? 'Samsung Internet' : /Firefox\/|FxiOS\//.test(s) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Other';
  const tablet = /iPad|Tablet|PlayBook|Silk/.test(s) || (/Android/.test(s) && !/Mobile/.test(s));
  const device = tablet ? 'tablet' : /Mobi|iPhone|iPod|Android/.test(s) ? 'mobile' : 'desktop';
  return { device, browser, os };
}

let geoReader; // undefined = not tried yet, null = not available
/**
 * Country (two letters) and city of the visitor.
 *  1. Headers set by the proxy in front of the app (Cloudflare, Vercel, or any
 *     proxy that sets x-geo-country / x-geo-city): no key and no database.
 *  2. A MaxMind GeoLite2 City file, when GEOIP_DB points at one and the
 *     optional `maxmind` package is installed.
 * Empty when neither is there (a local network has no location).
 */
export async function visitorPlace(req, geoDbPath = '') {
  const h = (name) => clip(req.headers?.[name], 80);
  let country = (h('cf-ipcountry') || h('x-vercel-ip-country') || h('x-geo-country') || h('x-country-code')).toUpperCase();
  let city = h('cf-ipcity') || h('x-vercel-ip-city') || h('x-geo-city');
  try { city = decodeURIComponent(city); } catch { /* keep as sent */ }
  if (!/^[A-Z]{2}$/.test(country) || country === 'XX' || country === 'T1') country = '';
  if (!country && geoDbPath) {
    if (geoReader === undefined) {
      try { const maxmind = await import('maxmind'); geoReader = await maxmind.open(geoDbPath); } catch { geoReader = null; }
    }
    try {
      const hit = geoReader?.get(req.ip);
      if (hit) { country = clip(hit.country?.iso_code, 2).toUpperCase(); city = clip(hit.city?.names?.en, 80); }
    } catch { /* an address the file does not know */ }
  }
  return { country, city: country ? city : '' };
}

/** A page path fit for grouping: no query, ids replaced by ":id", capped. */
export function cleanPath(path = '') {
  const p = String(path || '/').split(/[?#]/)[0].replace(/\/[0-9a-f]{24}(?=\/|$)/gi, '/:id').replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/{2,}/g, '/');
  return clip(p.startsWith('/') ? p : `/${p}`, 200) || '/';
}

export const cleanId = (s) => (/^[A-Za-z0-9_-]{8,40}$/.test(String(s || '')) ? String(s) : '');

/** Middle value and the value 95% stay under, for a list of numbers. */
export function spread(values) {
  const v = (values || []).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return { count: 0, median: 0, p95: 0, max: 0 };
  return { count: v.length, median: v[Math.floor((v.length - 1) / 2)], p95: v[Math.min(v.length - 1, Math.ceil(v.length * 0.95) - 1)], max: v[v.length - 1] };
}
