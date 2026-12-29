import { problemDetailsSchema } from '@server/lib/http/problem';
import { REQUEST_ID_HEADER } from '@server/lib/http/request-id';
import { rateLimitKey } from '@server/middleware/rate-limit';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import { askPreviousSchema, askQuestionSchema } from '../question';
import type { AskService } from '../service';

export interface AskRouteOptions {
  readonly askService: AskService;
  readonly trustProxy?: boolean;
}

const problemSchema: Record<string, unknown> = z.toJSONSchema(problemDetailsSchema);

function problem(description: string): NonNullable<DocumentDecoration['responses']>[string] {
  return {
    description,
    content: { 'application/problem+json': { schema: problemSchema } },
  };
}

const askParamsSchema = z.object({ id: z.uuid() });
const askBodySchema = z.object({
  question: askQuestionSchema,
  previous: askPreviousSchema.optional(),
});

const askResponses: DocumentDecoration['responses'] = {
  200: {
    description:
      'The `Answer program` as a plain-text stream. Each chunk is OpenUI Lang; the browser renders it as pieces arrive.',
    content: { 'text/plain': { schema: { type: 'string' } } },
  },
  400: problem(
    'RFC 9457 problem returned when the analysis id, the question or the previous answer is invalid.',
  ),
  404: problem(
    'RFC 9457 problem returned before any model call: the neutral repository-not-found type when the analysis is unknown, expired or out of scope (a private repository), the same 404 the analysis routes return; analysis-not-found when a public analysis has not completed yet.',
  ),
  429: problem(
    'RFC 9457 problem returned when the per-client Ask quota or the global daily cap is spent; `Retry-After` is set.',
  ),
  502: problem(
    'RFC 9457 problem returned when the AI provider fails; its raw text is never returned.',
  ),
  503: problem('RFC 9457 problem returned when Ask is not configured on this server.'),
};

/** `POST /analyses/:id/ask` — compose and stream one `Answer`. */
export function registerAskRoute<const App extends AnyElysia>(app: App, options: AskRouteOptions) {
  return app.post(
    '/analyses/:id/ask',
    async ({ params, body, request, server, requestId }) => {
      const clientKey = rateLimitKey(request, server, options.trustProxy ?? false);
      const response = await options.askService.ask({
        analysisId: params.id,
        question: body.question,
        ...(body.previous !== undefined ? { previous: body.previous } : {}),
        clientKey,
        signal: request.signal,
      });

      const headers = new Headers(response.headers);
      headers.set(REQUEST_ID_HEADER, requestId);
      return new Response(response.body, { status: response.status, headers });
    },
    {
      params: askParamsSchema,
      body: askBodySchema,
      detail: {
        summary: 'Ask gitg about one analysis',
        description:
          'Streams an Answer program composed only from the Answer components. Facts are read by the browser from the stored analysis. A follow-up may carry the previous question and its Answer program; the model never receives repository names of dependencies, paths or diagnostics.',
        tags: ['ask'],
        responses: askResponses,
      },
    },
  );
}
