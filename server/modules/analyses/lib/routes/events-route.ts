import { appendVary } from '@server/lib/http/vary';
import { rateLimitKey } from '@server/middleware/rate-limit';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { sse } from 'elysia';
import { z } from 'zod';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { problem } from './responses';

export interface AnalysisEventsRouteOptions {
  readonly analysisService: AnalysisService;
  readonly trustProxy?: boolean;
}

const eventsParamsSchema = z.object({ id: z.uuid() });

const SSE_RETRY_MS = 3000;
const HEARTBEAT_BYTES = new TextEncoder().encode(': heartbeat\n\n');

const eventsResponses: DocumentDecoration['responses'] = {
  200: {
    description:
      'Server-Sent Events stream. Each event carries `id` = seq, `event` = stage, and `retry` on the first frame; the `data` payload is `{ analysisId, timestamp, stage, progress, message? }`. A `: heartbeat` comment is sent every 15 s and the stream closes after the terminal event. Pass `Last-Event-ID` to replay only later events.',
    content: {
      'text/event-stream': {
        schema: {
          type: 'string',
          description:
            'SSE frames (`id`, `event`, `retry`, `data`) terminated by a blank line, interleaved with `: heartbeat` comment frames.',
        },
      },
    },
  },
  400: problem('RFC 9457 problem returned when the analysis id is not a UUID.'),
  404: problem(
    'RFC 9457 problem returned with the shared repository-not-found type when the analysis does not exist or belongs to a different scope. Sent before the first event, so it arrives as application/problem+json.',
  ),
  429: problem(
    'RFC 9457 problem returned when this client IP or the process already has too many open streams; `Retry-After` is set and no stream is opened.',
  ),
  503: problem('RFC 9457 problem returned when the event stream service is unavailable.'),
};

function parseLastEventId(header: string | null): number | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** `GET /analyses/:id/events` — Server-Sent Events progress with replay. */
export function registerAnalysisEventsRoute<const App extends AnyElysia>(
  app: App,
  options: AnalysisEventsRouteOptions,
) {
  return app.get(
    '/analyses/:id/events',
    async function* ({ params, request, server, set }) {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;

      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      set.headers['cache-control'] = hasToken
        ? 'private, no-store, no-transform'
        : 'no-cache, no-transform';
      set.headers['x-accel-buffering'] = 'no';
      set.headers['content-type'] = 'text/event-stream';

      const lastEventId = parseLastEventId(request.headers.get('last-event-id'));
      const clientKey = rateLimitKey(request, server, options.trustProxy ?? false);

      try {
        let first = true;
        for await (const chunk of options.analysisService.subscribeEvents(params.id, {
          ...(token !== undefined ? { token } : {}),
          ...(lastEventId !== undefined ? { lastEventId } : {}),
          clientKey,
          signal: request.signal,
        })) {
          if (chunk.type === 'heartbeat') {
            yield HEARTBEAT_BYTES;
            continue;
          }

          const { event } = chunk;
          yield sse({
            id: event.seq,
            event: event.stage,
            ...(first ? { retry: SSE_RETRY_MS } : {}),
            data: {
              analysisId: params.id,
              timestamp: event.timestamp,
              stage: event.stage,
              progress: event.progress,
              ...(event.message !== null ? { message: event.message } : {}),
            },
          });
          first = false;
        }
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }
    },
    {
      params: eventsParamsSchema,
      detail: {
        summary: 'Stream analysis progress events',
        description:
          'Server-Sent Events for one analysis. Validates scope before the first event (problems arrive as application/problem+json), replays rows after `Last-Event-ID`, then follows live LISTEN/NOTIFY updates. Sends a heartbeat comment every 15 s and closes after the terminal event or when the client disconnects.',
        tags: ['analyses'],
        responses: eventsResponses,
      },
    },
  );
}
