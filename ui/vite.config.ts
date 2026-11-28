import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    // Same path as in production (nginx): the detector running locally on :8081.
    proxy: {
      '/detector': { target: 'http://localhost:8081', rewrite: (p) => p.replace(/^\/detector/, '') },
    },
  },
});
