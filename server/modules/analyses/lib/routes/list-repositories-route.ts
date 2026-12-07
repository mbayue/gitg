import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import { DEFAULT_REPOSITORY_PAGE_SIZE, MAX_REPOSITORY_PAGE_SIZE } from '../repository-model';
import type { AnalysisService } from '../service';
import { repositoryListResponseSchema } from './repository-schemas';
import { json, problem } from './responses';

export interface ListRepositoriesRouteOptions {
  readonly analysisService: AnalysisService;
}

const listQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_REPOSITORY_PAGE_SIZE)
    .default(DEFAULT_REPOSITORY_PAGE_SIZE),
  cursor: z.string().min(1).max(2048).optional(),
});

const listJsonSchema: Record<string, unknown> = z.toJSONSchema(repositoryListResponseSchema);

const listResponses: DocumentDecoration['responses'] = {
  200: json(
    'Public repositories that have at least one completed analysis, newest latest analysis first. `meta.nextCursor` is opaque and signed; `null` on the last page.',
    listJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when limit is out of range or the cursor is invalid.'),
};

/** `GET /repositories` — browse public repositories with a completed analysis. */
export function registerListRepositoriesRoute<const App extends AnyElysia>(
  app: App,
  options: ListRepositoriesRouteOptions,
) {
  return app.get(
    '/repositories',
    async ({ query, requestId }) => {
      const result = await options.analysisService.listRepositories({
        limit: query.limit,
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      });

      return {
        data: result.items,
        meta: { requestId, nextCursor: result.nextCursor },
      };
    },
    {
      query: listQuerySchema,
      detail: {
        summary: 'List analyzed public repositories',
        description: `Lists only public repositories that have at least one completed analysis, newest latest analysis first, with opaque cursor pagination (\`limit\` defaults to ${DEFAULT_REPOSITORY_PAGE_SIZE}, maximum ${MAX_REPOSITORY_PAGE_SIZE}).`,
        tags: ['repositories'],
        responses: listResponses,
      },
    },
  );
}
