import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * The API origin the dev server proxies to. In production the same server that
 * serves this build also serves the API, so there is never a cross-origin call.
 */
const apiTarget = process.env.GITG_API_TARGET ?? `http://localhost:${process.env.PORT ?? 3000}`;

/** The dev port; `dev:all` inherits it from the environment. */
const webPort = Number(process.env.GITG_WEB_PORT ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': `${root}src`,
      '@server': `${root}server`,
      '@shared': `${root}shared`,
    },
  },
  server: {
    port: webPort,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
      '/openapi': { target: apiTarget, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
