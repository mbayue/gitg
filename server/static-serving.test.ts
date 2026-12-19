import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createLogger } from '@server/lib/logger';

const ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg_test',
  CORS_ORIGINS: 'http://localhost:5173',
  LOG_LEVEL: 'silent',
} as const;

const INDEX_HTML = '<!doctype html><html><body><div id="root"></div></body></html>';

const tempDirs: string[] = [];

function createStaticDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gitg-static-'));
  tempDirs.push(dir);
  writeFileSync(join(dir, 'index.html'), INDEX_HTML);
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'globalThis.gitg = true;');
  return dir;
}

function createTestApp(staticDir: string) {
  return createApp({
    env: parseEnv(ENV),
    logger: createLogger({ level: 'silent' }),
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    staticDir,
  });
}

async function boot(staticDir: string) {
  const app = createTestApp(staticDir);
  await app.modules;
  return app;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('production static serving', () => {
  it('serves the built app for a deep link that matches no file', async () => {
    const app = await boot(createStaticDir());

    const response = await app.handle(
      new Request('http://localhost/analyses/6f1c1f8e-2d5f-4f1b-9d5c-0d5c1c2b3a4e'),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toBe(INDEX_HTML);
  });

  it('serves the root document with no-cache and hashed assets as immutable', async () => {
    const app = await boot(createStaticDir());

    const root = await app.handle(new Request('http://localhost/'));
    expect(root.status).toBe(200);
    expect(root.headers.get('cache-control')).toBe('no-cache');
    expect(await root.text()).toBe(INDEX_HTML);

    const asset = await app.handle(new Request('http://localhost/assets/app-abc123.js'));
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toBe('globalThis.gitg = true;');
  });

  it('redirects direct /index.html requests to / so the router avoids a soft 404', async () => {
    const app = await boot(createStaticDir());

    const response = await app.handle(new Request('http://localhost/index.html?from=bookmark'));
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('/?from=bookmark');
  });

  it('answers unmatched HTML routes with HTTP 404 and the app document', async () => {
    const app = await boot(createStaticDir());

    const response = await app.handle(
      new Request('http://localhost/does-not-exist', { headers: { accept: 'text/html' } }),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toBe('no-cache');
  });

  it('keeps unknown API paths as RFC 9457 problem details', async () => {
    const app = await boot(createStaticDir());

    const response = await app.handle(
      new Request('http://localhost/api/v1/does-not-exist', {
        headers: { 'x-request-id': 'static-fallback-1' },
      }),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('x-request-id')).toBe('static-fallback-1');
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: 404,
      instance: '/api/v1/does-not-exist',
      requestId: 'static-fallback-1',
    });
  });

  it('never answers an unknown API path with the app document', async () => {
    const app = await boot(createStaticDir());

    for (const path of ['/api', '/api/v1', '/api/v1/nope', '/openapi/nope']) {
      const response = await app.handle(new Request(`http://localhost${path}`));
      expect(response.headers.get('content-type') ?? '').not.toContain('text/html');
    }
  });

  it('does not invent an app document when no build exists', async () => {
    const app = await boot(join(tmpdir(), 'gitg-static-missing-directory'));

    const response = await app.handle(new Request('http://localhost/analyses/unknown'));
    expect(response.status).toBe(404);
  });
});

describe('static file misses', () => {
  it('answers a missing built asset with 404 rather than the app document', async () => {
    const app = await boot(createStaticDir());

    const response = await app.handle(new Request('http://localhost/assets/missing.js'));

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type') ?? '').not.toContain('text/html');
  });
});
