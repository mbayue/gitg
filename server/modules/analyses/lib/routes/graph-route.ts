import { success } from '@server/lib/http/envelope';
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
    'Gzipped JSON envelope whose `data.graph` is the serialized graphology graph.',
    graphJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when owner, repo or ref is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access.'),
  404: problem('RFC 9457 problem returned when no completed analysis exists.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

const encoder = new TextEncoder();

/** `GET /repositories/:owner/:repo/graph` — the gzipped graph for the current commit. */
export function registerGraphRoute<const App extends AnyElysia>(
  app: App,
  options: GraphRouteOptions,
) {
  return app.get(
    '/repositories/:owner/:repo/graph',
    async ({ params, query, request, requestId }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;

      let graph: Awaited<ReturnType<AnalysisService['getGraph']>>;
      try {
        graph = await options.analysisService.getGraph({
          owner: params.owner,
          repo: params.repo,
          ...(query.ref !== undefined ? { ref: query.ref } : {}),
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken);
      }

      const body = success(
        {
          analysisId: graph.analysisId,
          sha: graph.sha,
          truncated: graph.truncated,
          graph: graph.graph,
        },
        requestId,
      );
      const gzip = Bun.gzipSync(encoder.encode(JSON.stringify(body)));

      return new Response(gzip, {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          vary: GITHUB_TOKEN_HEADER,
          'x-request-id': requestId,
          ...(hasToken ? { 'cache-control': 'private, no-store' } : {}),
        },
      });
    },
    {
      params: graphParamsSchema,
      query: graphQuerySchema,
      detail: {
        summary: 'Fetch a repository graph',
        description:
          'Resolves the ref to its current commit live, then returns that commit’s completed graph gzipped. Returns 404 ANALYSIS_NOT_FOUND without starting work when none exists.',
        tags: ['analyses'],
        responses: graphResponses,
      },
    },
  );
}
