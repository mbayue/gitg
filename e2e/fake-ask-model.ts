import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

/**
 * The fake Ask model for the offline browser suite. The production server never
 * builds or imports it: only `e2e/server.ts` passes it to `createApp`.
 *
 * A question containing "slow" streams slowly enough to press Stop, and one
 * containing "fail once" breaks mid-stream on its first attempt so the panel's
 * retry can be driven.
 */
export const FAKE_ANSWER_PROGRAM =
  'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")';

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
  totalTokens: 11,
} as const;

/** Streams the fixed program in small chunks, like the real Gateway does. */
export function createFakeAskModel(program: string = FAKE_ANSWER_PROGRAM): MockLanguageModelV3 {
  const failedOnce = new Set<string>();

  return new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async (options) => {
      const prompt = JSON.stringify(options.prompt ?? []);
      const slow = prompt.includes('slow');
      const failOnce = prompt.includes('fail once') && !failedOnce.has(prompt);
      if (failOnce) failedOnce.add(prompt);

      const deltas = program.split(/(?<=\n)/).map((delta) => ({
        type: 'text-delta' as const,
        id: 'answer',
        delta,
      }));

      if (failOnce) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start' as const, id: 'answer' },
              ...deltas.slice(0, 1),
              { type: 'error' as const, error: new Error('fake mid-stream failure') },
            ],
            chunkDelayInMs: slow ? 350 : 1,
          }),
          warnings: [],
        };
      }

      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 'answer' },
            ...deltas,
            { type: 'text-end' as const, id: 'answer' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage: USAGE,
            },
          ],
          chunkDelayInMs: slow ? 350 : 1,
        }),
        warnings: [],
      };
    },
  });
}
