import { createSlice, nanoid } from '@reduxjs/toolkit';

const storedTheme = typeof localStorage !== 'undefined' ? localStorage.getItem('cf-theme') : null;

const slice = createSlice({
  name: 'ui',
  initialState: { theme: storedTheme === 'light' ? 'light' : 'dark', toasts: [], socketConnected: false },
  reducers: {
    setTheme(s, a) { s.theme = a.payload; try { localStorage.setItem('cf-theme', a.payload); } catch { /* ignore */ } },
    pushToast: { reducer(s, a) { s.toasts.push(a.payload); }, prepare(toast) { return { payload: { id: nanoid(), type: 'info', ...toast } }; } },
    dismissToast(s, a) { s.toasts = s.toasts.filter((t) => t.id !== a.payload); },
    setSocketConnected(s, a) { s.socketConnected = a.payload; },
  },
});

export const { setTheme, pushToast, dismissToast, setSocketConnected } = slice.actions;
export const toast = {
  success: (message) => pushToast({ type: 'success', message }),
  error: (message) => pushToast({ type: 'error', message }),
  info: (message) => pushToast({ type: 'info', message }),
};
export default slice.reducer;
