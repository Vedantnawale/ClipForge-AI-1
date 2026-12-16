export function formatDuration(sec, { ms = false } = {}) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const base = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  if (!ms) return base;
  const frac = Math.round((sec - Math.floor(sec)) * 10);
  return `${base}.${frac}`;
}

export function parseTimestamp(str) {
  if (typeof str === 'number') return str;
  const parts = String(str).trim().split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return NaN;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

export function timeAgo(date) {
  if (!date) return '';
  const diff = (Date.now() - new Date(date).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return `${Math.floor(diff / 86400)} d ago`;
}

export const LANGUAGE_LABELS = { auto: 'Auto-detect', hi: 'Hindi', hinglish: 'Hinglish', en: 'English' };
export const STATUS_STYLES = {
  draft: 'badge-ghost', importing: 'badge-info', ready: 'badge-secondary', processing: 'badge-warning', completed: 'badge-success', failed: 'badge-error',
  queued: 'badge-ghost', running: 'badge-warning', cancelled: 'badge-ghost', none: 'badge-ghost', rendering: 'badge-warning',
};
export const RATIO_DIMS = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1], '4:5': [4, 5] };

export const LAYOUT_LABELS = { auto: 'Auto', fill: 'Fill', split: 'Split', three: 'Three', screenshare: 'Screenshare', fit: 'Fit' };
