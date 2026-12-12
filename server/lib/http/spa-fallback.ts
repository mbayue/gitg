import { existsSync } from 'node:fs';
import { Elysia, NotFoundError } from 'elysia';

/**
 * Path prefixes the API owns. The single-page app fallback must never answer
 * them, so an unknown API path keeps returning RFC 9457 problem details instead
 * of the app document.
 */
const API_PATH_PREFIXES = ['/api', '/openapi'] as const;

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

export interface SpaFallbackOptions {
  /** Absolute path of the built `index.html` that every app route renders. */
  readonly indexPath: string;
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

    return new Response(await document, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
      },
    });
  });
}
