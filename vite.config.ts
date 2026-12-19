import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/** Preloads the emitted Latin Inter variable font so LCP text avoids a CSS discovery round trip. */
function preloadLatinInterFont(): Plugin {
  return {
    name: 'preload-latin-inter-font',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (ctx.bundle === undefined) return [];
        const latinFont = Object.keys(ctx.bundle).find((name) =>
          /^assets\/inter-latin-wght-normal-[^/]+\.woff2$/.test(name),
        );
        if (latinFont === undefined) return [];
        return [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'font',
              type: 'font/woff2',
              href: `/${latinFont}`,
              crossorigin: '',
            },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}

/**
 * The API origin the dev server proxies to. In production the same server that
 * serves this build also serves the API, so there is never a cross-origin call.
 */
const apiTarget = process.env.GITG_API_TARGET ?? `http://localhost:${process.env.PORT ?? 3000}`;

/** The dev port; `dev:all` inherits it from the environment. */
const webPort = Number(process.env.GITG_WEB_PORT ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss(), preloadLatinInterFont()],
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
