import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE || '/api/v1',
  withCredentials: true,
  timeout: 30_000,
});

/** Normalizes backend error shape {error:{code,message,details}} into Error.message */
export function errorMessage(err, fallback = 'Something went wrong') {
  const data = err?.response?.data;
  if (data?.error?.message) {
    const details = Array.isArray(data.error.details) ? data.error.details.map((d) => d.message).join('; ') : '';
    return details ? `${data.error.message}: ${details}` : data.error.message;
  }
  if (err?.code === 'ECONNABORTED') return 'The request timed out';
  if (err?.message === 'Network Error') return 'Cannot reach the API. Is the backend running?';
  return err?.message || fallback;
}

export const authApi = {
  me: () => api.get('/auth/me').then((r) => r.data.user),
  login: (body) => api.post('/auth/login', body).then((r) => r.data.user),
  register: (body) => api.post('/auth/register', body).then((r) => r.data.user),
  logout: () => api.post('/auth/logout'),
  update: (body) => api.patch('/auth/me', body).then((r) => r.data.user),
};

export const projectsApi = {
  list: (params) => api.get('/projects', { params }).then((r) => r.data),
  create: (body) => api.post('/projects', body).then((r) => r.data.project),
  get: (id) => api.get(`/projects/${id}`).then((r) => r.data),
  update: (id, body) => api.patch(`/projects/${id}`, body).then((r) => r.data.project),
  remove: (id) => api.delete(`/projects/${id}`),
  analyze: (id, settings) => api.post(`/projects/${id}/analyze`, { settings }).then((r) => r.data),
  regenerate: (id, settings) => api.post(`/projects/${id}/regenerate-clips`, { settings }).then((r) => r.data),
  cancel: (id) => api.post(`/projects/${id}/cancel`).then((r) => r.data),
  progress: (id) => api.get(`/projects/${id}/progress`).then((r) => r.data),
  transcript: (id, display) => api.get(`/projects/${id}/transcript`, { params: display ? { display } : {} }).then((r) => r.data.transcript),
  saveTranscript: (id, segments) => api.put(`/projects/${id}/transcript`, { segments }).then((r) => r.data),
  clips: (id) => api.get(`/projects/${id}/clips`).then((r) => r.data.clips),
  createClip: (id, body) => api.post(`/projects/${id}/clips`, body).then((r) => r.data.clip),
  exportAll: (id, body) => api.post(`/projects/${id}/export`, body).then((r) => r.data),
  exports: (id) => api.get(`/projects/${id}/exports`).then((r) => r.data.exports),
  sourceUrl: (id) => `/api/v1/projects/${id}/source`,
  /** The light 720p copy the editor plays when the original is heavy (made once, in the background). */
  proxyUrl: (id) => `/api/v1/projects/${id}/proxy`,
  ensureProxy: (id, retry = false) => api.post(`/projects/${id}/proxy`, { retry }).then((r) => r.data.status),
  thumbnailUrl: (id) => `/api/v1/projects/${id}/thumbnail`,
};

export const videosApi = {
  upload: (projectId, file, onProgress) => {
    const form = new FormData();
    form.append('projectId', projectId);
    form.append('video', file);
    return api.post('/videos/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 0,
      onUploadProgress: (e) => onProgress?.(e.total ? e.loaded / e.total : 0, e.loaded),
    }).then((r) => r.data.project);
  },
  importUrl: (projectId, url) => api.post('/videos/import-url', { projectId, url }).then((r) => r.data),
  status: (projectId) => api.get(`/videos/${projectId}/status`).then((r) => r.data),
};

export const clipsApi = {
  get: (id) => api.get(`/clips/${id}`).then((r) => r.data),
  update: (id, body) => api.patch(`/clips/${id}`, body).then((r) => r.data.clip),
  updateFull: (id, body) => api.patch(`/clips/${id}`, body).then((r) => r.data),
  remove: (id) => api.delete(`/clips/${id}`),
  exportClip: (id, body) => api.post(`/clips/${id}/export`, body).then((r) => r.data.export),
  /** Smart framing runs shot detection + per-shot analysis: allow a few minutes for long clips. */
  detectFaces: (id) => api.post(`/clips/${id}/detect-faces`, null, { timeout: 10 * 60_000 }).then((r) => r.data.clip),
  exports: (id) => api.get(`/clips/${id}/exports`).then((r) => r.data.exports),
  previewUrl: (id, version) => `/api/v1/clips/${id}/preview${version ? `?v=${encodeURIComponent(version)}` : ''}`,
  srtUrl: (id) => `/api/v1/clips/${id}/captions.srt`,
  /** Pauses in the clip's speech (source seconds), for "cut the pauses". */
  silences: (id, body) => api.post(`/clips/${id}/silences`, body, { timeout: 5 * 60_000 }).then((r) => r.data.silences),
  waveform: (id, start, end) => api.get(`/clips/${id}/waveform`, { params: { start, end }, timeout: 5 * 60_000 }).then((r) => r.data),
  coverUrl: (id, t) => `/api/v1/clips/${id}/cover?t=${encodeURIComponent(t.toFixed(3))}`,
  duplicate: (id) => api.post(`/clips/${id}/duplicate`).then((r) => r.data.clip),
};

export const exportsApi = {
  list: (params) => api.get('/exports', { params }).then((r) => r.data),
  status: (id) => api.get(`/exports/${id}/status`).then((r) => r.data),
  retry: (id) => api.post(`/exports/${id}/retry`).then((r) => r.data.export),
  cancel: (id) => api.post(`/exports/${id}/cancel`).then((r) => r.data.export),
  remove: (id) => api.delete(`/exports/${id}`),
  downloadUrl: (id) => `/api/v1/exports/${id}/download`,
};

export const jobsApi = {
  list: (params) => api.get('/jobs', { params }).then((r) => r.data.jobs),
  get: (id) => api.get(`/jobs/${id}`).then((r) => r.data.job),
  cancel: (id) => api.post(`/jobs/${id}/cancel`).then((r) => r.data.job),
};

export const compositionsApi = {
  list: (projectId) => api.get('/compositions', { params: { projectId } }).then((r) => r.data.compositions),
  create: (body) => api.post('/compositions', body).then((r) => r.data.composition),
  forClip: (projectId, clipId) => api.post('/compositions', { projectId, clipId }).then((r) => r.data.composition),
  get: (id) => api.get(`/compositions/${id}`).then((r) => r.data),
  update: (id, body) => api.patch(`/compositions/${id}`, body).then((r) => r.data),
  remove: (id) => api.delete(`/compositions/${id}`),
  renderPreview: (id) => api.post(`/compositions/${id}/preview`).then((r) => r.data),
  previewUrl: (id, version) => `/api/v1/compositions/${id}/preview${version ? `?v=${encodeURIComponent(version)}` : ''}`,
  exportComposition: (id) => api.post(`/compositions/${id}/export`).then((r) => r.data.export),
  exports: (id) => api.get(`/compositions/${id}/exports`).then((r) => r.data.exports),
};

export const assetsApi = {
  list: (projectId) => api.get('/assets', { params: { projectId } }).then((r) => r.data.assets),
  upload: (projectId, file, onProgress) => {
    const form = new FormData();
    form.append('projectId', projectId);
    form.append('file', file);
    return api.post('/assets', form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 0, onUploadProgress: (e) => onProgress?.(e.total ? e.loaded / e.total : 0) }).then((r) => r.data.asset);
  },
  remove: (id) => api.delete(`/assets/${id}`),
  streamUrl: (id) => `/api/v1/assets/${id}/stream`,
  waveform: (id) => api.get(`/assets/${id}/waveform`, { timeout: 5 * 60_000 }).then((r) => r.data),
};

/** The user's own reel themes (the built-in ones ship with the app). */
export const themesApi = {
  list: () => api.get('/themes').then((r) => r.data.themes),
  create: (body) => api.post('/themes', body).then((r) => r.data.theme),
  remove: (id) => api.delete(`/themes/${id}`),
};
/** Address of a bundled font file (see shared/fonts). */
export const fontUrl = (file) => `${api.defaults.baseURL}/meta/fonts/${encodeURIComponent(file)}`;

export const metaApi = {
  health: () => api.get('/meta/health', { validateStatus: () => true }).then((r) => r.data),
  capabilities: () => api.get('/meta/capabilities').then((r) => r.data),
  spelling: (words) => api.post('/meta/spelling', { words }).then((r) => r.data),
};
