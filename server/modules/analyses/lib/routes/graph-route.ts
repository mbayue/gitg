import { appendVary } from '@server/lib/http/vary';
import {
  GITHUB_TOKEN_HEADER,
  ownerSchema,
  repoNameSchema,
  revisionRefSchema,
} from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { graphResponseSchema } from './schemas';

export interface GraphRouteOptions {
  readonly analysisService: AnalysisService;
}

const graphParamsSchema = z.object({ owner: ownerSchema, repo: repoNameSchema });
const graphQuerySchema = z.object({ ref: revisionRefSchema });

const graphJsonSchema: Record<string, unknown> = z.toJSONSchema(graphResponseSchema);

const graphResponses: DocumentDecoration['responses'] = {
  200: json(
    'Deliberate envelope exception: the raw `{ analysisId, sha, truncated, graph }` body (no data/meta). Send `Accept-Encoding: gzip` to receive the stored gzip bytes verbatim; without gzip the same JSON is decompressed once. The request id is in `x-request-id`.',
    graphJsonSchema,
  ),
  304: {
    description: 'Not Modified when `If-None-Match` matches the analysis-derived ETag.',
  },
  400: problem('RFC 9457 problem returned when owner, repo or ref is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access.'),
  404: problem('RFC 9457 problem returned when no completed analysis exists.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/** True when the client's `Accept-Encoding` allows gzip (explicitly or via `*`). */
export function acceptsGzip(header: string | null): boolean {
  if (header === null || header.trim().length === 0) return false;

  let wildcard: boolean | undefined;
  for (const part of header.split(',')) {
    const segments = part.trim().toLowerCase().split(';');
    const name = segments[0]?.trim();
    if (name === undefined || name.length === 0) continue;

    let quality = 1;
    for (const parameter of segments.slice(1)) {
      const [key, value] = parameter.trim().split('=');
      if (key === 'q' && value !== undefined) {
        const parsed = Number.parseFloat(value);
        if (Number.isFinite(parsed)) quality = parsed;
      }
    }

    if (name === 'gzip') return quality > 0;
    if (name === '*') wildcard = quality > 0;
  }

  return wildcard ?? false;
}

export function matchesEtag(header: string | null, etag: string): boolean {
  if (header === null) return false;
  const normalize = (value: string): string => value.trim().replace(/^W\//, '');
  const target = normalize(etag);
  return header.split(',').some((candidate) => {
    const trimmed = candidate.trim();
    return trimmed === '*' || normalize(trimmed) === target;
  });
}

/** Weak: the gzip and plain encodings are semantically equal representations. */
export function graphEtag(analysisId: string): string {
  return `W/"graph-${analysisId}"`;
}

/** `GET /repositories/:owner/:repo/graph` — the gzipped graph for the current commit. */
export function registerGraphRoute<const App extends AnyElysia>(
  app: App,
  options: GraphRouteOptions,
) {
  return app.get(
    '/repositories/:owner/:repo/graph',
    async ({ params, query, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, 'Accept-Encoding', GITHUB_TOKEN_HEADER);

      let graph: Awaited<ReturnType<AnalysisService['getGraph']>>;
      try {
        graph = await options.analysisService.getGraph({
          owner: params.owner,
          repo: params.repo,
          ...(query.ref !== undefined ? { ref: query.ref } : {}),
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      const etag = graphEtag(graph.analysisId);
      const headers: Record<string, string> = {
        'x-request-id': requestId,
        vary,
        etag,
        // Anonymous responses stay cacheable but must revalidate through the
        // ETag; a token-bearing response is never stored by a shared cache.
        'cache-control': hasToken ? 'private, no-store' : 'no-cache',
      };

      if (matchesEtag(request.headers.get('if-none-match'), etag)) {
        return new Response(null, { status: 304, headers });
      }

      if (acceptsGzip(request.headers.get('accept-encoding'))) {
        return new Response(graph.bytes as unknown as Uint8Array<ArrayBuffer>, {
          status: 200,
          headers: {
            ...headers,
            'content-type': 'application/json',
            'content-encoding': 'gzip',
          },
        });
      }

      const plain = Bun.gunzipSync(graph.bytes as unknown as Uint8Array<ArrayBuffer>);
      return new Response(plain, {
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
      });
    },
    {
      params: graphParamsSchema,
      query: graphQuerySchema,
      detail: {
        summary: 'Fetch a repository graph',
        description:
          'Resolves the ref to its current commit live, then serves that commit’s completed graph. The body deliberately omits the `{ data, meta }` envelope so the stored gzip bytes can be served without parsing: with `Accept-Encoding: gzip` the exact stored bytes are returned; otherwise they are gunzipped once. `Vary: Accept-Encoding, x-github-token`, an analysis-derived `ETag` and `If-None-Match`/304 are supported. Anonymous responses send `Cache-Control: no-cache`; a token-bearing response sends `private, no-store`. Returns 404 ANALYSIS_NOT_FOUND without starting work when none exists.',
        tags: ['analyses'],
        responses: graphResponses,
      },
    },
  );
}
