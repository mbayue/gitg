import { existsSync } from 'node:fs';
import {
  buildRepositorySeo,
  DEFAULT_SEO_DESCRIPTION,
  DEFAULT_SEO_TITLE,
  normalizeSiteOrigin,
} from '@shared/seo';
import { Elysia, NotFoundError } from 'elysia';
import { isApiPath } from './api-paths';

const REPO_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,40}$/;
const PULL_NUMBER_RE = /^[1-9]\d{0,8}$/;

export interface DocumentSeo {
  readonly title: string;
  readonly description: string;
  readonly robots: string;
  readonly canonicalUrl: string;
}

export interface PublicRepositorySeoLike {
  readonly owner: string;
  readonly repo: string;
  readonly description: string | null;
}

export interface DocumentSeoOptions {
  readonly siteOrigin?: string;
  readonly resolvePublicRepository?: (
    owner: string,
    repo: string,
  ) => Promise<PublicRepositorySeoLike | null>;
}

/** A browser page load asks for HTML or sets the document fetch destination. */
function isDocumentNavigation(request: Request): boolean {
  return (
    request.headers.get('sec-fetch-dest') === 'document' ||
    (request.headers.get('accept') ?? '').includes('text/html')
  );
}

/**
 * A miss for a file (its last segment has an extension) is a genuine 404, unless
 * the request is a page load: then the app's own not-found screen answers.
 */
function looksLikeFile(pathname: string): boolean {
  return pathname.slice(pathname.lastIndexOf('/') + 1).includes('.');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizePathname(pathname: string): string {
  return pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
}

function isRepoSegment(segment: string | undefined): segment is string {
  return (
    segment !== undefined && segment !== '.' && segment !== '..' && REPO_SEGMENT_RE.test(segment)
  );
}

interface ParsedRepositoryRoute {
  readonly owner: string;
  readonly repo: string;
  readonly isGraph: boolean;
  readonly isCommit: boolean;
}

function parseRepositoryRoute(cleanPath: string): ParsedRepositoryRoute | null {
  if (cleanPath === '/' || !cleanPath.startsWith('/')) return null;
  const segments = cleanPath.slice(1).split('/');
  const [owner, repo, third, fourth, fifth] = segments;
  if (owner === 'analyses' || !isRepoSegment(owner) || !isRepoSegment(repo)) return null;

  if (segments.length === 2) {
    return { owner, repo, isGraph: false, isCommit: false };
  }
  if (segments.length === 3 && third === 'graph') {
    return { owner, repo, isGraph: true, isCommit: false };
  }
  if (
    third === 'commit' &&
    fourth !== undefined &&
    COMMIT_SHA_RE.test(fourth) &&
    (segments.length === 4 || (segments.length === 5 && fifth === 'graph'))
  ) {
    return { owner, repo, isGraph: segments.length === 5, isCommit: true };
  }
  // A pull request opens as one commit compared with another.
  if (third === 'pull' && fourth !== undefined && PULL_NUMBER_RE.test(fourth)) {
    return { owner, repo, isGraph: true, isCommit: true };
  }
  return null;
}

async function lookupPublicRepository(
  options: DocumentSeoOptions | undefined,
  owner: string,
  repo: string,
): Promise<PublicRepositorySeoLike | null> {
  if (options?.resolvePublicRepository === undefined) return null;
  try {
    return await options.resolvePublicRepository(owner, repo);
  } catch {
    return null;
  }
}

interface DocumentRouteResult {
  readonly seo: DocumentSeo;
  readonly status: 200 | 404;
}

function buildDocumentRoute(
  cleanPath: string,
  repoRoute: ParsedRepositoryRoute | null,
  found: PublicRepositorySeoLike | null,
  siteOrigin?: string,
): DocumentRouteResult {
  const origin = normalizeSiteOrigin(siteOrigin);
  const homeCanonical = `${origin}/`;

  if (cleanPath === '/') {
    return {
      status: 200,
      seo: {
        title: DEFAULT_SEO_TITLE,
        description: DEFAULT_SEO_DESCRIPTION,
        robots: 'index, follow',
        canonicalUrl: homeCanonical,
      },
    };
  }

  if (/^\/analyses\/[^/]+$/.test(cleanPath)) {
    return {
      status: 200,
      seo: {
        title: DEFAULT_SEO_TITLE,
        description: DEFAULT_SEO_DESCRIPTION,
        robots: 'noindex, nofollow',
        canonicalUrl: homeCanonical,
      },
    };
  }

  if (repoRoute !== null) {
    if (found !== null) {
      const repoSeo = buildRepositorySeo({
        owner: found.owner,
        repo: found.repo,
        graph: repoRoute.isGraph,
        hasSha: repoRoute.isCommit,
        description: found.description,
      });
      return {
        status: 200,
        seo: {
          title: repoSeo.title,
          description: repoSeo.description,
          robots: repoSeo.robots,
          canonicalUrl: `${origin}${repoSeo.canonicalPath}`,
        },
      };
    }
    return {
      status: 200,
      seo: {
        title: DEFAULT_SEO_TITLE,
        description: DEFAULT_SEO_DESCRIPTION,
        robots: 'noindex, follow',
        canonicalUrl: homeCanonical,
      },
    };
  }

  return {
    status: 404,
    seo: {
      title: 'Page not found — gitg',
      description: DEFAULT_SEO_DESCRIPTION,
      robots: 'noindex, nofollow',
      canonicalUrl: homeCanonical,
    },
  };
}

async function resolveDocumentRoute(
  pathname: string,
  options: DocumentSeoOptions = {},
): Promise<DocumentRouteResult> {
  const cleanPath = normalizePathname(pathname);
  const repoRoute = parseRepositoryRoute(cleanPath);
  const found =
    repoRoute === null
      ? null
      : await lookupPublicRepository(options, repoRoute.owner, repoRoute.repo);
  return buildDocumentRoute(cleanPath, repoRoute, found, options.siteOrigin);
}

/** Resolves per-route `<head>` metadata; never echoes unverified or private repository names. */
export async function resolveDocumentSeo(
  pathname: string,
  options: DocumentSeoOptions = {},
): Promise<DocumentSeo> {
  const route = await resolveDocumentRoute(pathname, options);
  return route.seo;
}

function upsertHeadTag(html: string, pattern: RegExp, replacement: string): string {
  if (pattern.test(html)) {
    return html.replace(pattern, () => replacement);
  }
  return html.replace(/<\/head>/i, () => `    ${replacement}\n  </head>`);
}

/** Rewrites head SEO tags in a static HTML template using safely escaped values. */
export function applyDocumentSeo(html: string, seo: DocumentSeo): string {
  const title = escapeHtml(seo.title);
  const description = escapeHtml(seo.description);
  const robots = escapeHtml(seo.robots);
  const canonical = escapeHtml(seo.canonicalUrl);

  let next = html
    .replace(/<title>[^<]*<\/title>/i, () => `<title>${title}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="description" content="${description}" />`,
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:title" content="${title}" />`,
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:description" content="${description}" />`,
    )
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:url" content="${canonical}" />`,
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:title" content="${title}" />`,
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:description" content="${description}" />`,
    );

  next = upsertHeadTag(
    next,
    /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="robots" content="${robots}" />`,
  );
  next = upsertHeadTag(
    next,
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
    `<link rel="canonical" href="${canonical}" />`,
  );

  return next;
}

export interface SpaFallbackOptions {
  /** Absolute path of the built `index.html` that every app route renders. */
  readonly indexPath: string;
  readonly seo?: DocumentSeoOptions;
}

/**
 * Serves the built app document for any non-API navigation that matched no
 * route, so a deep link such as `/analyses/<id>` survives a refresh. Mounted
 * after the static plugin, so a real file still wins; an API path rethrows
 * `NotFoundError` and falls through to the RFC 9457 problem handler. Dotted
 * paths belonging to cached public repositories (e.g. `vercel/next.js`) still
 * receive HTML even when crawlers omit `Accept: text/html`.
 *
 * A route (not an `onError` handler) on purpose: an `onError` registered before
 * `errorHandler()` would answer every error itself and the diagnostics logged
 * for a 500 would be lost. When no build exists the plugin is a no-op.
 */
export function spaFallback(options: SpaFallbackOptions) {
  if (!existsSync(options.indexPath)) return new Elysia({ name: 'spa-disabled' });

  let document: Promise<string> | undefined;

  return new Elysia({ name: 'spa-fallback' }).get('/*', async ({ request }) => {
    const { pathname, search } = new URL(request.url);
    if (isApiPath(pathname)) throw new NotFoundError();

    const cleanPath = normalizePathname(pathname);
    if (cleanPath === '/index.html') {
      return new Response(null, {
        status: 301,
        headers: { location: `/${search}` },
      });
    }
    let route: DocumentRouteResult;
    if (looksLikeFile(pathname) && !isDocumentNavigation(request)) {
      const repoRoute = parseRepositoryRoute(cleanPath);
      if (repoRoute === null) throw new NotFoundError();
      const found = await lookupPublicRepository(options.seo, repoRoute.owner, repoRoute.repo);
      if (found === null) throw new NotFoundError();
      route = buildDocumentRoute(cleanPath, repoRoute, found, options.seo?.siteOrigin);
    } else {
      route = await resolveDocumentRoute(pathname, options.seo);
    }

    document ??= Bun.file(options.indexPath).text();
    const html = applyDocumentSeo(await document, route.seo);

    return new Response(html, {
      status: route.status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
      },
    });
  });
}
