export const num = (n) => new Intl.NumberFormat('en').format(Math.round(n || 0));
export function bytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024, i = 0;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
  return `${x >= 100 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}
export function seconds(s) {
  const v = Number(s) || 0;
  if (v < 60) return `${v < 10 ? v.toFixed(1) : Math.round(v)} s`;
  if (v < 3600) return `${Math.floor(v / 60)} min ${Math.round(v % 60)} s`;
  return `${Math.floor(v / 3600)} h ${Math.round((v % 3600) / 60)} min`;
}
export const date = (d) => (d ? new Date(d).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const dateTime = (d) => (d ? new Date(d).toLocaleString('en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en', { day: 'numeric', month: 'short' });
const regions = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
export function country(code) {
  if (!code || code === 'Unknown') return 'Unknown';
  try { return regions?.of(code) || code; } catch { return code; }
}
/** "Pune, IN" → "Pune, India" */
export const place = (name) => { const m = /^(.*), ([A-Z]{2})$/.exec(name || ''); return m ? `${m[1]}, ${country(m[2])}` : name; };
export const pct = (part, whole) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');
