import { describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Elysia } from 'elysia';
import { spaFallback } from './spa-fallback';

function appWithIndex(): Elysia {
  const dir = mkdtempSync(join(tmpdir(), 'gitg-spa-'));
  const indexPath = join(dir, 'index.html');
  writeFileSync(indexPath, '<!doctype html><title>gitg</title>');
  return new Elysia().use(spaFallback({ indexPath }));
}

describe('spa fallback', () => {
  it('serves the app for a deep link', async () => {
    const response = await appWithIndex().handle(new Request('http://localhost/analyses/abc'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('<title>gitg</title>');
  });

  it('answers a missing file with a 404 for a plain request', async () => {
    const response = await appWithIndex().handle(new Request('http://localhost/missing.js'));
    expect(response.status).toBe(404);
  });

  it('serves the app for a page load of a dotted path so the router shows not-found', async () => {
    const response = await appWithIndex().handle(
      new Request('http://localhost/anything.with.dot', { headers: { accept: 'text/html' } }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<title>gitg</title>');
  });

  it('never answers an API path', async () => {
    const response = await appWithIndex().handle(
      new Request('http://localhost/api/v1/nope', { headers: { accept: 'text/html' } }),
    );
    expect(response.status).toBe(404);
  });
});
