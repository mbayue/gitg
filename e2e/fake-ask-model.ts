import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

/**
 * The fake Ask model for the offline browser suite. The production server never
 * builds or imports it: only `e2e/server.ts` passes it to `createApp`.
 */
export const FAKE_ANSWER_PROGRAM =
  'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")';

/** Streams the fixed program in small chunks, like the real Gateway does. */
export function createFakeAskModel(program: string = FAKE_ANSWER_PROGRAM): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'answer' },
          ...program.split(/(?<=\n)/).map((delta) => ({
            type: 'text-delta' as const,
            id: 'answer',
            delta,
          })),
          { type: 'text-end', id: 'answer' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 10, text: 10, reasoning: 0 },
              totalTokens: 11,
            },
          },
        ],
        chunkDelayInMs: 1,
      }),
      warnings: [],
    }),
  });
}
