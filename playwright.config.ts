import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright runs the real API and the built app offline: the server boots on
 * the `gitg_test` database with the deterministic `mock/gitg` adapter, and
 * serves `dist/`, exactly like production. Nothing here touches the network.
 *
 * The API is started by `e2e/server.ts` under `webServer`; the base URL is the
 * API's own origin, so no proxy and no CORS are involved.
 */
const PORT = Number(process.env.E2E_PORT ?? 4173);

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
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } },
    },
  ],
  webServer: {
    command: 'bun e2e/server.ts',
    url: `http://127.0.0.1:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      E2E_PORT: String(PORT),
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? 'postgresql://gitg:gitg@localhost:5433/gitg_test',
      POSTGRES_PORT: process.env.POSTGRES_PORT ?? '5433',
    },
  },
});
