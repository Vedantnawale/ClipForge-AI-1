import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import { projectsApi, errorMessage } from '../api/client.js';

/**
 * Holds the project list for the dashboard plus a map of live job states
 * (fed by Socket.IO) that any page can read.
 */
export const fetchProjects = createAsyncThunk('projects/list', async (params, { rejectWithValue }) => {
  try { return await projectsApi.list(params); } catch (err) { return rejectWithValue(errorMessage(err)); }
});

const slice = createSlice({
  name: 'projects',
  initialState: { items: [], total: 0, status: 'idle', error: null, jobs: {}, exportsLive: {} },
  reducers: {
    projectUpdated(s, a) {
      const idx = s.items.findIndex((p) => p.id === a.payload.id);
      if (idx >= 0) s.items[idx] = { ...s.items[idx], ...a.payload };
    },
    projectDeleted(s, a) { s.items = s.items.filter((p) => p.id !== a.payload.id); s.total = Math.max(0, s.total - 1); },
    jobUpdated(s, a) { s.jobs[a.payload.id] = { ...(s.jobs[a.payload.id] || {}), ...a.payload }; },
    exportUpdated(s, a) { s.exportsLive[a.payload.id] = a.payload; },
  },
  extraReducers: (b) => {
    b.addCase(fetchProjects.pending, (s) => { s.status = 'loading'; s.error = null; })
      .addCase(fetchProjects.fulfilled, (s, a) => { s.items = a.payload.projects; s.total = a.payload.total; s.status = 'idle'; })
      .addCase(fetchProjects.rejected, (s, a) => { s.status = 'idle'; s.error = a.payload; });
  },
});

export const { projectUpdated, projectDeleted, jobUpdated, exportUpdated } = slice.actions;
export default slice.reducer;
