import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import { authApi, errorMessage } from '../api/client.js';

export const fetchMe = createAsyncThunk('auth/me', async (_, { rejectWithValue }) => {
  try { return await authApi.me(); } catch (err) { return rejectWithValue(err?.response?.status === 401 ? null : errorMessage(err)); }
});
export const login = createAsyncThunk('auth/login', async (body, { rejectWithValue }) => {
  try { return await authApi.login(body); } catch (err) { return rejectWithValue(errorMessage(err)); }
});
export const register = createAsyncThunk('auth/register', async (body, { rejectWithValue }) => {
  try { return await authApi.register(body); } catch (err) { return rejectWithValue(errorMessage(err)); }
});
export const logout = createAsyncThunk('auth/logout', async () => { await authApi.logout(); });
export const updateMe = createAsyncThunk('auth/update', async (body, { rejectWithValue }) => {
  try { return await authApi.update(body); } catch (err) { return rejectWithValue(errorMessage(err)); }
});

const slice = createSlice({
  name: 'auth',
  initialState: { user: null, status: 'idle', error: null, initialized: false },
  reducers: {},
  extraReducers: (b) => {
    b.addCase(fetchMe.pending, (s) => { s.status = 'loading'; })
      .addCase(fetchMe.fulfilled, (s, a) => { s.user = a.payload; s.status = 'idle'; s.initialized = true; })
      .addCase(fetchMe.rejected, (s, a) => { s.user = null; s.status = 'idle'; s.initialized = true; s.error = a.payload || null; });
    for (const t of [login, register]) {
      b.addCase(t.pending, (s) => { s.status = 'loading'; s.error = null; })
        .addCase(t.fulfilled, (s, a) => { s.user = a.payload; s.status = 'idle'; })
        .addCase(t.rejected, (s, a) => { s.status = 'idle'; s.error = a.payload; });
    }
    b.addCase(updateMe.fulfilled, (s, a) => { s.user = a.payload; })
      .addCase(logout.fulfilled, (s) => { s.user = null; });
  },
});

export default slice.reducer;
