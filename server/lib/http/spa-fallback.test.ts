import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SEO_DESCRIPTION, DEFAULT_SEO_TITLE, DEFAULT_SITE_ORIGIN } from '@shared/seo';
import { Elysia } from 'elysia';
import { applyDocumentSeo, resolveDocumentSeo, spaFallback } from './spa-fallback';

const FULL_TEMPLATE = [
  '<!doctype html><html><head>',
  '<meta name="description" content="old" />',
  '<meta name="robots" content="index, follow" />',
  '<link rel="canonical" href="https://gitg.xyz/" />',
  '<meta property="og:title" content="old" />',
  '<meta property="og:description" content="old" />',
  '<meta property="og:url" content="https://gitg.xyz/" />',
  '<meta name="twitter:title" content="old" />',
  '<meta name="twitter:description" content="old" />',
  '<title>gitg</title>',
  '</head><body></body></html>',
].join('');

function appWithIndex(
  template = '<!doctype html><title>gitg</title>',
  seo?: Parameters<typeof spaFallback>[0]['seo'],
): Elysia {
  const dir = mkdtempSync(join(tmpdir(), 'gitg-spa-'));
  const indexPath = join(dir, 'index.html');
  writeFileSync(indexPath, template);
  return new Elysia().use(spaFallback({ indexPath, seo }));
}

describe('spa fallback', () => {
  it('serves the app for a deep link', async () => {
    const response = await appWithIndex().handle(new Request('http://localhost/analyses/abc'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('<title>gitg');
  });

  it('answers a missing file with a 404 for a plain request', async () => {
    const response = await appWithIndex().handle(new Request('http://localhost/missing.js'));
    expect(response.status).toBe(404);
  });

  it('serves cached public dotted repositories without Accept: text/html while keeping missing dotted files 404', async () => {
    const app = appWithIndex(FULL_TEMPLATE, {
      resolvePublicRepository: async (owner, repo) =>
        owner === 'vercel' && repo === 'next.js'
          ? { owner: 'vercel', repo: 'next.js', description: 'The React Framework' }
          : null,
    });

    const dottedRepo = await app.handle(new Request('http://localhost/vercel/next.js'));
    expect(dottedRepo.status).toBe(200);
    const html = await dottedRepo.text();
    expect(html).toContain('<title>vercel/next.js — gitg</title>');
    expect(html).toContain('<meta name="robots" content="index, follow" />');
    expect(html).toContain('<link rel="canonical" href="https://gitg.xyz/vercel/next.js" />');

    const unknownRepo = await app.handle(new Request('http://localhost/nobody/missing.js'));
    expect(unknownRepo.status).toBe(404);

    const missingAsset = await app.handle(new Request('http://localhost/assets/missing.js'));
    expect(missingAsset.status).toBe(404);
  });

  it('serves the app with HTTP 404 for a page load of a dotted path so the router shows not-found', async () => {
    const response = await appWithIndex().handle(
      new Request('http://localhost/anything.with.dot', { headers: { accept: 'text/html' } }),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('<title>Page not found — gitg</title>');
  });

  it('answers unmatched HTML routes with HTTP 404 and noindex while keeping root HTTP 200 no-cache', async () => {
    const app = appWithIndex(FULL_TEMPLATE);

    const notFound = await app.handle(
      new Request('http://localhost/does-not-exist', { headers: { accept: 'text/html' } }),
    );
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get('content-type')).toContain('text/html');
    expect(notFound.headers.get('cache-control')).toBe('no-cache');
    const notFoundHtml = await notFound.text();
    expect(notFoundHtml).toContain('<title>Page not found — gitg</title>');
    expect(notFoundHtml).toContain('<meta name="robots" content="noindex, nofollow" />');

    const root = await app.handle(
      new Request('http://localhost/', { headers: { accept: 'text/html' } }),
    );
    expect(root.status).toBe(200);
    expect(root.headers.get('cache-control')).toBe('no-cache');
  });

  it('never answers an API path', async () => {
    const response = await appWithIndex().handle(
      new Request('http://localhost/api/v1/nope', { headers: { accept: 'text/html' } }),
    );
    expect(response.status).toBe(404);
  });

  it('escapes HTML entities safely in applyDocumentSeo', () => {
    const rendered = applyDocumentSeo(FULL_TEMPLATE, {
      title: 'acme/app <script>"$&" & more — gitg',
      description: 'Fast "graph" & <AST> tool ($1) for repos',
      robots: 'index, follow',
      canonicalUrl: 'https://gitg.xyz/acme/app?a=1&b="2"',
    });

    expect(rendered).toContain(
      '<title>acme/app &lt;script&gt;&quot;$&amp;&quot; &amp; more — gitg</title>',
    );
    expect(rendered).toContain(
      '<meta name="description" content="Fast &quot;graph&quot; &amp; &lt;AST&gt; tool ($1) for repos" />',
    );
    expect(rendered).toContain(
      '<link rel="canonical" href="https://gitg.xyz/acme/app?a=1&amp;b=&quot;2&quot;" />',
    );
    expect(rendered).not.toContain('<script>');
  });

  it('resolves public cached repository summary, graph, and commit routes without leaking private misses', async () => {
    const resolvePublicRepository = async (owner: string, repo: string) => {
      if (owner === 'Acme' && repo === 'Web') {
        return { owner: 'acme', repo: 'web', description: 'Dependency explorer & graph tool' };
      }
      return null;
    };

    const summary = await resolveDocumentSeo('/Acme/Web', { resolvePublicRepository });
    expect(summary).toEqual({
      title: 'acme/web — gitg',
      description: 'Dependency explorer & graph tool',
      robots: 'index, follow',
      canonicalUrl: 'https://gitg.xyz/acme/web',
    });

    const graph = await resolveDocumentSeo('/Acme/Web/graph', { resolvePublicRepository });
    expect(graph.title).toBe('acme/web graph — gitg');
    expect(graph.robots).toBe('index, follow');
    expect(graph.canonicalUrl).toBe('https://gitg.xyz/acme/web');

    const commit = await resolveDocumentSeo('/Acme/Web/commit/abcdef1/graph', {
      resolvePublicRepository,
    });
    expect(commit.title).toBe('acme/web graph — gitg');
    expect(commit.robots).toBe('noindex, follow');
    expect(commit.canonicalUrl).toBe('https://gitg.xyz/acme/web');

    for (const path of ['/Acme/Web/pull/7', '/Acme/Web/pull/7/files']) {
      const pull = await resolveDocumentSeo(path, { resolvePublicRepository });
      expect(pull.title).toBe('acme/web graph — gitg');
      expect(pull.robots).toBe('noindex, follow');
      expect(pull.canonicalUrl).toBe('https://gitg.xyz/acme/web');
    }
    const noPull = await resolveDocumentSeo('/Acme/Web/pull/new', { resolvePublicRepository });
    expect(noPull.title).toBe('Page not found — gitg');

    const privateOrMissing = await resolveDocumentSeo('/secret-org/secret-repo', {
      resolvePublicRepository,
    });
    expect(privateOrMissing.robots).toBe('noindex, follow');
    expect(privateOrMissing.canonicalUrl).toBe('https://gitg.xyz/');
    expect(JSON.stringify(privateOrMissing)).not.toContain('secret-org');
    expect(JSON.stringify(privateOrMissing)).not.toContain('secret-repo');

    const errorLookup = await resolveDocumentSeo('/secret-org/exploded', {
      resolvePublicRepository: async () => {
        throw new Error('db offline');
      },
    });
    expect(errorLookup.robots).toBe('noindex, follow');
    expect(errorLookup.canonicalUrl).toBe('https://gitg.xyz/');

    const analysis = await resolveDocumentSeo('/analyses/1234', { resolvePublicRepository });
    expect(analysis.robots).toBe('noindex, nofollow');
    expect(analysis.canonicalUrl).toBe('https://gitg.xyz/');

    const unknown = await resolveDocumentSeo('/unknown/nested/extra/route', {
      resolvePublicRepository,
    });
    expect(unknown.title).toBe('Page not found — gitg');
    expect(unknown.robots).toBe('noindex, nofollow');
    expect(unknown.canonicalUrl).toBe('https://gitg.xyz/');
  });

  it('keeps static index.html defaults aligned with shared/seo.ts', () => {
    const html = readFileSync(join(import.meta.dir, '..', '..', '..', 'index.html'), 'utf8');
    expect(html).toContain(`<title>${DEFAULT_SEO_TITLE}</title>`);
    expect(html).toContain(`<meta name="description" content="${DEFAULT_SEO_DESCRIPTION}" />`);
    expect(html).toContain(`<link rel="canonical" href="${DEFAULT_SITE_ORIGIN}/" />`);
  });
});
