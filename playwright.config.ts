import { defineConfig, devices } from '@playwright/test';
import { resolveTestDatabaseUrl } from './server/test-helpers';

/**
 * Playwright runs the real API and the built app offline: the server boots on
 * the `gitg_test` database with the deterministic `mock/gitg` adapter, and
 * serves `dist/`, exactly like production. Nothing here touches the network.
 *
 * The API is started by `e2e/server.ts` under `webServer`; the base URL is the
 * API's own origin, so no proxy and no CORS are involved.
 */
const PORT = Number(process.env.E2E_PORT ?? 4173);

/** Sigma draws through WebGL; SwiftShader renders it without a GPU. */
const WEBGL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
/**
 * SwiftShader is far too slow for the flowers of Bloom, which are drawn on a 2D canvas:
 * the frames pile up until the next test cannot open its page. Without it, the browser
 * draws them itself and keeps up.
 */
const GRAPHICS_ARGS = [...WEBGL_ARGS, '--disable-accelerated-2d-canvas'];
const DESKTOP = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1440, height: 900 },
  launchOptions: { args: GRAPHICS_ARGS },
};
const MOBILE = {
  ...devices['Pixel 7'],
  viewport: { width: 390, height: 844 },
  launchOptions: { args: GRAPHICS_ARGS },
};
/**
 * The graph workspace and Bloom journeys again in the dark theme (the app follows the
 * system colour scheme until a choice is saved). Specs that already loop over
 * both themes, or that are not about the workspace, run light only.
 */
const DARK_JOURNEYS = [
  'graph.e2e.ts',
  'graph-controls.e2e.ts',
  'inspector.e2e.ts',
  'ask-rail.e2e.ts',
  'bloom-ask.e2e.ts',
  'bloom.e2e.ts',
  'bloom-code.e2e.ts',
  'bloom-files.e2e.ts',
  'bloom-home.e2e.ts',
  'bloom-planting.e2e.ts',
  'bloom-reach.e2e.ts',
  'bloom-revisions.e2e.ts',
].map((file) => `**/${file}`);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    colorScheme: 'light',
  },
  projects: [
    { name: 'desktop', use: DESKTOP },
    { name: 'mobile', use: MOBILE },
    {
      name: 'desktop-dark',
      testMatch: DARK_JOURNEYS,
      use: { ...DESKTOP, colorScheme: 'dark' },
    },
    {
      name: 'mobile-dark',
      testMatch: DARK_JOURNEYS,
      use: { ...MOBILE, colorScheme: 'dark' },
    },
  ],
  webServer: {
    command: 'bun e2e/server.ts',
    url: `http://127.0.0.1:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      E2E_PORT: String(PORT),
      TEST_DATABASE_URL: resolveTestDatabaseUrl(),
      POSTGRES_PORT: process.env.POSTGRES_PORT ?? '5432',
    },
  },
});
