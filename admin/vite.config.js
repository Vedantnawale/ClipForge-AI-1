import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The admin panel is its own app. In development it proxies /api to the same
// backend as the main app, so the login cookie stays same-origin.
const apiTarget = process.env.VITE_API_PROXY || 'http://127.0.0.1:4000';

export default defineConfig({
  plugins: [react()],
  server: { port: 5180, proxy: { '/api': { target: apiTarget, changeOrigin: true } } },
  build: { outDir: 'dist', sourcemap: false },
});
