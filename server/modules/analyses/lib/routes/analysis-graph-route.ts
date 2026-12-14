import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisGraphView } from '../model';
import type { AnalysisService } from '../service';
import { acceptsGzip, graphEtag, matchesEtag } from './graph-route';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { graphResponseSchema } from './schemas';
export interface AnalysisGraphRouteOptions {
  readonly analysisService: AnalysisService;
}

const analysisGraphParamsSchema = z.object({ id: z.uuid() });

const graphJsonSchema: Record<string, unknown> = z.toJSONSchema(graphResponseSchema);

const analysisGraphResponses: DocumentDecoration['responses'] = {
  200: json(
    'Deliberate envelope exception: the raw `{ analysisId, sha, truncated, graph }` body (no data/meta). Send `Accept-Encoding: gzip` to receive the stored gzip bytes verbatim; without gzip the same JSON is decompressed once. The request id is in `x-request-id`.',
    graphJsonSchema,
  ),
  304: {
    description: 'Not Modified when `If-None-Match` matches the analysis-derived ETag.',
  },
  400: problem('RFC 9457 problem returned when the analysis id is not a UUID.'),
  404: problem(
    'RFC 9457 problem returned with the shared repository-not-found type when the analysis is unknown, not completed, or belongs to a different scope, so an unknown id is indistinguishable from an unreadable one.',
  ),
};

/**
 * `GET /analyses/:id/graph` — the stored graph of one completed analysis by
 * its immutable id. Resolves by id (never a live branch ref), so an open view
 * keeps working after the branch head moves. Scope rules and the neutral
 * 404 match `GET /analyses/:id`.
 */
export function registerAnalysisGraphRoute<const App extends AnyElysia>(
  app: App,
  options: AnalysisGraphRouteOptions,
) {
  return app.get(
    '/analyses/:id/graph',
    async ({ params, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, 'Accept-Encoding', GITHUB_TOKEN_HEADER);
      const readQuery = token !== undefined ? { token } : {};
      // Postgres renders uuids in lowercase, so this equals the stored id's ETag.
      const etag = graphEtag(params.id.toLowerCase());
      const headers: Record<string, string> = {
        'x-request-id': requestId,
        vary,
        etag,
        // A public snapshot never changes, but its repository can turn
        // private, so caches must revalidate and the scope check runs on every
        // read. A revalidation answers 304 after a scope check that never
        // loads the snapshot bytes. A token-bearing response is never stored
        // by a shared cache.
        'cache-control': hasToken ? 'private, no-store' : 'public, no-cache',
      };

      if (matchesEtag(request.headers.get('if-none-match'), etag)) {
        try {
          await options.analysisService.assertGraphReadable(params.id, readQuery);
        } catch (error) {
          rethrowWithIsolation(error, hasToken, vary);
        }
        return new Response(null, { status: 304, headers });
      }

      let graph: AnalysisGraphView;
      try {
        graph = await options.analysisService.getGraphByAnalysisId(params.id, readQuery);
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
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
      params: analysisGraphParamsSchema,
      detail: {
        summary: 'Fetch the graph of one analysis',
        description:
          'Serves the stored graph snapshot by immutable analysis id, without resolving any live ref. The body deliberately omits the `{ data, meta }` envelope so the stored gzip bytes can be served without parsing: with `Accept-Encoding: gzip` the exact stored bytes are returned; otherwise they are gunzipped once. `Vary: Accept-Encoding, x-github-token`, an analysis-derived `ETag` and `If-None-Match`/304 are supported. Anonymous responses send `Cache-Control: public, no-cache`, so every reuse revalidates against the scope check; a token-bearing response sends `private, no-store`. Reads check the stored scope, never GitHub.',
        tags: ['analyses'],
        responses: analysisGraphResponses,
      },
    },
  );
}
