import { existsSync } from 'node:fs';
import { Elysia, NotFoundError } from 'elysia';

/**
 * Path prefixes the API owns. The single-page app fallback must never answer
 * them, so an unknown API path keeps returning RFC 9457 problem details instead
 * of the app document.
 */
const API_PATH_PREFIXES = ['/api', '/openapi'] as const;

const DEFAULT_SITE_ORIGIN = 'https://gitg.xyz';
const DEFAULT_TITLE = 'gitg: repository intelligence';
const DEFAULT_DESCRIPTION =
  'Explore any GitHub repository as an interactive WebGL dependency graph with blast-radius traces and fact-grounded answers.';

const REPO_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,40}$/;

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

function isApiPath(pathname: string): boolean {
  return API_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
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

function summarizeRepoDescription(owner: string, repo: string, raw: string | null): string {
  const normalized = raw?.replace(/\s+/g, ' ').trim() ?? '';
  if (normalized.length === 0) {
    return `Explore ${owner}/${repo}'s dependency graph, packages, and blast-radius traces on gitg.`;
  }
  if (normalized.length <= 160) return normalized;
  return `${normalized.slice(0, 159).trimEnd()}…`;
}

function parseRepositoryRoute(cleanPath: string): {
  readonly owner: string;
  readonly repo: string;
  readonly isGraph: boolean;
  readonly isCommit: boolean;
} | null {
  if (cleanPath === '/' || !cleanPath.startsWith('/')) return null;
  const segments = cleanPath.slice(1).split('/');
  if (segments[0] === 'analyses') return null;

  const isRepoSegment = (s: string | undefined): s is string =>
    s !== undefined && s !== '.' && s !== '..' && REPO_SEGMENT_RE.test(s);

  if (segments.length === 2 && isRepoSegment(segments[0]) && isRepoSegment(segments[1])) {
    return { owner: segments[0], repo: segments[1], isGraph: false, isCommit: false };
  }
  if (
    segments.length === 3 &&
    isRepoSegment(segments[0]) &&
    isRepoSegment(segments[1]) &&
    segments[2] === 'graph'
  ) {
    return { owner: segments[0], repo: segments[1], isGraph: true, isCommit: false };
  }
  if (
    segments.length === 4 &&
    isRepoSegment(segments[0]) &&
    isRepoSegment(segments[1]) &&
    segments[2] === 'commit' &&
    segments[3] !== undefined &&
    COMMIT_SHA_RE.test(segments[3])
  ) {
    return { owner: segments[0], repo: segments[1], isGraph: false, isCommit: true };
  }
  if (
    segments.length === 5 &&
    isRepoSegment(segments[0]) &&
    isRepoSegment(segments[1]) &&
    segments[2] === 'commit' &&
    segments[3] !== undefined &&
    COMMIT_SHA_RE.test(segments[3]) &&
    segments[4] === 'graph'
  ) {
    return { owner: segments[0], repo: segments[1], isGraph: true, isCommit: true };
  }
  return null;
}

/** Resolves per-route `<head>` metadata; never echoes unverified or private repository names. */
export async function resolveDocumentSeo(
  pathname: string,
  options: DocumentSeoOptions = {},
): Promise<DocumentSeo> {
  const origin = (options.siteOrigin ?? DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
  const homeCanonical = `${origin}/`;
  const cleanPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');

  if (cleanPath === '/') {
    return {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      robots: 'index, follow',
      canonicalUrl: homeCanonical,
    };
  }

  if (/^\/analyses\/[^/]+$/.test(cleanPath)) {
    return {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      robots: 'noindex, nofollow',
      canonicalUrl: homeCanonical,
    };
  }

  const repoRoute = parseRepositoryRoute(cleanPath);
  if (repoRoute !== null) {
    let found: PublicRepositorySeoLike | null = null;
    if (options.resolvePublicRepository !== undefined) {
      try {
        found = await options.resolvePublicRepository(repoRoute.owner, repoRoute.repo);
      } catch {
        found = null;
      }
    }
    if (found !== null) {
      const slug = `${found.owner}/${found.repo}`;
      return {
        title: `${slug}${repoRoute.isGraph ? ' graph' : ''} — gitg`,
        description: summarizeRepoDescription(found.owner, found.repo, found.description),
        robots: repoRoute.isCommit ? 'noindex, follow' : 'index, follow',
        canonicalUrl: `${origin}/${encodeURIComponent(found.owner)}/${encodeURIComponent(found.repo)}`,
      };
    }
    return {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      robots: 'noindex, follow',
      canonicalUrl: homeCanonical,
    };
  }

  return {
    title: 'Page not found — gitg',
    description: DEFAULT_DESCRIPTION,
    robots: 'noindex, nofollow',
    canonicalUrl: homeCanonical,
  };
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

  if (/<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i.test(next)) {
    next = next.replace(
      /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="robots" content="${robots}" />`,
    );
  } else {
    next = next.replace(
      /<\/head>/i,
      () => `    <meta name="robots" content="${robots}" />\n  </head>`,
    );
  }

  if (/<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i.test(next)) {
    next = next.replace(
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
      () => `<link rel="canonical" href="${canonical}" />`,
    );
  } else {
    next = next.replace(
      /<\/head>/i,
      () => `    <link rel="canonical" href="${canonical}" />\n  </head>`,
    );
  }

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
 * `NotFoundError` and falls through to the RFC 9457 problem handler.
 *
 * A route (not an `onError` handler) on purpose: an `onError` registered before
 * `errorHandler()` would answer every error itself and the diagnostics logged
 * for a 500 would be lost. When no build exists the plugin is a no-op.
 */
export function spaFallback(options: SpaFallbackOptions) {
  if (!existsSync(options.indexPath)) return new Elysia({ name: 'spa-disabled' });

  let document: Promise<string> | undefined;

  return new Elysia({ name: 'spa-fallback' }).get('/*', async ({ request }) => {
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname) || (looksLikeFile(pathname) && !isDocumentNavigation(request)))
      throw new NotFoundError();

    document ??= Bun.file(options.indexPath).text();
    const seo = await resolveDocumentSeo(pathname, options.seo);
    const html = applyDocumentSeo(await document, seo);

    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
      },
    });
  });
}
