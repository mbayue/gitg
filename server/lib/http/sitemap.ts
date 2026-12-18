import { serializeErrorForLog } from '@server/lib/logger';
import { normalizeSiteOrigin } from '@shared/seo';
import { Elysia } from 'elysia';
import type { Logger } from 'pino';
import { isApiPath } from './api-paths';

export interface SitemapRepository {
  readonly owner: string;
  readonly repo: string;
  readonly completedAt: string;
}

export interface SitemapPluginOptions {
  readonly siteOrigin?: string;
  readonly logger?: Pick<Logger, 'warn'>;
  readonly listPublicRepositories?: () => Promise<readonly SitemapRepository[]>;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildSitemapXml(origin: string, repositories: readonly SitemapRepository[]): string {
  const entries = [
    `  <url>\n    <loc>${escapeXml(`${origin}/`)}</loc>\n  </url>`,
    ...repositories
      .filter(
        (entry) =>
          entry.owner.toLowerCase() !== 'analyses' && !isApiPath(`/${entry.owner}/${entry.repo}`),
      )
      .map(
        (entry) =>
          `  <url>\n    <loc>${escapeXml(`${origin}/${encodeURIComponent(entry.owner)}/${encodeURIComponent(entry.repo)}`)}</loc>\n    <lastmod>${escapeXml(entry.completedAt)}</lastmod>\n  </url>`,
      ),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`;
}

/** Serves `/sitemap.xml` for `/` and public analyzed repositories, degrading cleanly on DB errors. */
export function sitemapPlugin(options: SitemapPluginOptions = {}) {
  const origin = normalizeSiteOrigin(options.siteOrigin);

  return new Elysia({ name: 'sitemap' }).get('/sitemap.xml', async () => {
    let repositories: readonly SitemapRepository[] = [];
    let degraded = false;
    if (options.listPublicRepositories !== undefined) {
      try {
        repositories = await options.listPublicRepositories();
      } catch (error) {
        degraded = true;
        options.logger?.warn(
          { err: serializeErrorForLog(error) },
          'Failed to list public repositories for sitemap',
        );
        repositories = [];
      }
    }

    return new Response(buildSitemapXml(origin, repositories), {
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': degraded ? 'no-store' : 'public, max-age=300',
      },
    });
  });
}
