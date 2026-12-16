import { configureStore } from '@reduxjs/toolkit';
import auth from './authSlice.js';
import ui from './uiSlice.js';
import projects from './projectsSlice.js';

export const store = configureStore({
  reducer: { auth, ui, projects },
});
