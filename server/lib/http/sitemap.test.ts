import { describe, expect, it } from 'bun:test';
import { Elysia } from 'elysia';
import { sitemapPlugin } from './sitemap';

describe('sitemap plugin', () => {
  it('renders XML urlset with root and XML-escaped public repositories', async () => {
    const app = new Elysia().use(
      sitemapPlugin({
        siteOrigin: 'https://gitg.xyz/',
        listPublicRepositories: async () => [
          { owner: 'mock', repo: 'gitg', completedAt: '2026-12-18T00:00:00.000Z' },
          { owner: 'acme&co', repo: 'web<app>', completedAt: '2026-12-17T12:30:00.000Z' },
        ],
      }),
    );

    const response = await app.handle(new Request('http://localhost/sitemap.xml'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(response.headers.get('cache-control')).toContain('max-age=300');

    const xml = await response.text();
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://gitg.xyz/</loc>');
    expect(xml).toContain('<loc>https://gitg.xyz/mock/gitg</loc>');
    expect(xml).toContain('<lastmod>2026-12-18T00:00:00.000Z</lastmod>');
    expect(xml).toContain('<loc>https://gitg.xyz/acme%26co/web%3Capp%3E</loc>');
  });

  it('degrades gracefully to root sitemap entry when listing throws', async () => {
    const app = new Elysia().use(
      sitemapPlugin({
        listPublicRepositories: async () => {
          throw new Error('database unavailable');
        },
      }),
    );

    const response = await app.handle(new Request('http://localhost/sitemap.xml'));
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain('<loc>https://gitg.xyz/</loc>');
  });
});
