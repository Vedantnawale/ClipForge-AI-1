import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.VITE_API_PROXY || 'http://127.0.0.1:4000';

// The dev server proxies /api and /socket.io to the backend so the auth cookie
// stays same-origin and no CORS configuration is needed in development.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // the caption / theme engine in ../shared is used by the backend and by this app
    fs: { allow: ['..'] },
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
      '/socket.io': { target: apiTarget, changeOrigin: true, ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
