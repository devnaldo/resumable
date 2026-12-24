import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    license: { fileName: 'third-party-notices.md' },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env['RESUMABLE_API_URL'] ?? 'http://127.0.0.1:4000',
        changeOrigin: false,
      },
    },
  },
  preview: {
    port: 4173,
  },
});
