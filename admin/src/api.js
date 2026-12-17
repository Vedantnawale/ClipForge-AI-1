import axios from 'axios';

export const api = axios.create({ baseURL: import.meta.env.VITE_API_BASE || '/api/v1', withCredentials: true, timeout: 60_000 });

export function errorMessage(err, fallback = 'Something went wrong') {
  if (err?.response?.data?.error?.message) return err.response.data.error.message;
  if (err?.message === 'Network Error') return 'Cannot reach the API. Is the backend running?';
  return err?.message || fallback;
}

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const get = (path, params) => api.get(path, { params }).then((r) => r.data);

export const adminApi = {
  me: () => get('/admin/me').then((d) => d.user),
  login: (email, password) => api.post('/auth/login', { email, password }).then((r) => r.data.user),
  logout: () => api.post('/auth/logout'),
  overview: (days) => get('/admin/overview', { days, tz }),
  users: () => get('/admin/users').then((d) => d.users),
  setRole: (id, role) => api.patch(`/admin/users/${id}/role`, { role }).then((r) => r.data.user),
  jobs: (days) => get('/admin/jobs', { days, tz }),
  storage: () => get('/admin/storage'),
  system: () => get('/admin/system'),
  analytics: (days) => get('/admin/analytics', { days, tz }),
};
