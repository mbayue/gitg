import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER, safeRelativePathSchema } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisFileView } from '../model';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { analysisFileResponseSchema } from './schemas';

export interface AnalysisFileRouteOptions {
  readonly analysisService: AnalysisService;
}

const analysisFileParamsSchema = z.object({ id: z.uuid() });
const analysisFileQuerySchema = z.object({ path: safeRelativePathSchema });

const analysisFileJsonSchema: Record<string, unknown> = z.toJSONSchema(analysisFileResponseSchema);

const analysisFileResponses: DocumentDecoration['responses'] = {
  200: json(
    'One file at the analysed commit. `content` is `null` for a binary file or one over 500 KB, and `omittedReason` says which.',
    analysisFileJsonSchema,
  ),
  400: problem(
    'RFC 9457 problem returned when the analysis id is not a UUID or the path is unsafe.',
  ),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access to the repository.'),
  404: problem(
    'RFC 9457 problem returned with the shared repository-not-found type when the analysis is unknown, not completed, or belongs to a different scope; also returned when the file, the commit or the repository is no longer on GitHub.',
  ),
  413: problem('RFC 9457 problem returned when the repository archive exceeds the size limit.'),
  422: problem('RFC 9457 problem returned when the archive is unreadable or unsafe.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable or returns an error.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/**
 * `GET /analyses/:id/file?path=` — one file's text at the analysed commit. The
 * stored scope is checked first, so a private repository's code is only read
 * for the token that analysed it.
 */
export function registerAnalysisFileRoute<const App extends AnyElysia>(
  app: App,
  options: AnalysisFileRouteOptions,
) {
  return app.get(
    '/analyses/:id/file',
    async ({ params, query, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let view: AnalysisFileView;
      try {
        view = await options.analysisService.getFileByAnalysisId(params.id, query.path, {
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      // The repository can turn private later, so a cache must always ask again.
      if (!hasToken) set.headers['cache-control'] = 'public, no-cache';
      return success(view, requestId);
    },
    {
      params: analysisFileParamsSchema,
      query: analysisFileQuerySchema,
      detail: {
        summary: 'Read one file of an analysis',
        description:
          'Returns the UTF-8 text of one file exactly as it was at the analysed commit, or the reason it is omitted. The stored scope is checked before GitHub is asked.',
        tags: ['analyses'],
        responses: analysisFileResponses,
      },
    },
  );
}
