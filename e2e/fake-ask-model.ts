import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

/**
 * The fake Ask model for the offline browser suite. The production server never
 * builds or imports it: only `e2e/server.ts` passes it to `createApp`.
 *
 * Each surface the journeys need has its own fixed `Answer program`, matched by
 * the question text in the user turn: a starter tap renders the breakdown, the
 * shared-dependency ranking, diagnostics or a package table; a row tap asks who
 * depends on something; and any other typed question gets a Stat plus
 * follow-up chips. The programs carry no repository facts: the components read
 * the stored analysis themselves (ADR 0009).
 *
 * A question containing "slow" streams slowly enough to press Stop, and one
 * containing "fail once" breaks mid-stream on its first attempt so the panel's
 * retry can be driven.
 */

const PROGRAMS = {
  /** The default for a typed question: one count and two follow-up chips. */
  stat: [
    'root = Stack([title, total, next])',
    'title = Heading("Files indexed")',
    'total = Stat("files")',
    'next = FollowUps([{kind: "diagnostics"}, {kind: "largest"}])',
  ].join('\n'),

  /** Starter: the mix of dependencies by ecosystem. */
  breakdown: [
    'root = Stack([title, chart, next])',
    'title = Heading("Dependencies by ecosystem")',
    'chart = DependencyBreakdown("ecosystem")',
    'next = FollowUps([{kind: "largest"}])',
  ].join('\n'),

  /** Starter: the ranking of dependencies shared by the most packages. */
  shared: [
    'root = Stack([title, rows, next])',
    'title = Heading("Most shared dependencies")',
    'rows = TopDependencies(10)',
    'next = FollowUps([{kind: "diagnostics"}])',
  ].join('\n'),

  /** Starter: what went wrong while parsing. */
  diagnostics: [
    'root = Stack([title, groups, next])',
    'title = Heading("Parsing diagnostics")',
    'groups = DiagnosticGroups()',
    'next = FollowUps([{kind: "largest"}])',
  ].join('\n'),

  /** Starter: which packages exist. */
  packages: [
    'root = Stack([title, rows])',
    'title = Heading("Packages")',
    'rows = PackageTable()',
  ].join('\n'),

  /** A table row asks who depends on a dependency. */
  dependents: [
    'root = Stack([title, rows, next])',
    'title = Heading("Dependents")',
    'rows = DependencyTable()',
    'next = FollowUps([{kind: "largest"}])',
  ].join('\n'),

  /** A typed question that re-stages the graph: the largest Islands. */
  largest: [
    'root = Stack([focus, title, rows])',
    'focus = Focus("largest", "largest")',
    'title = Heading("Largest islands")',
    'rows = IslandTable()',
  ].join('\n'),

  /** A typed question the model answers with two stage directions and two cards. */
  combined: [
    'root = Stack([focus, haze, title, rows, diagnosticsTitle, groups])',
    'focus = Focus("largest", "largest")',
    'haze = Haze("diagnostics")',
    'title = Heading("Largest islands")',
    'rows = IslandTable()',
    'diagnosticsTitle = Heading("Parsing diagnostics")',
    'groups = DiagnosticGroups()',
  ].join('\n'),
};

export const FAKE_ANSWER_PROGRAM = PROGRAMS.stat;

/**
 * The visitor's question, taken from the delimited block the user turn wraps it
 * in. The system prompt also mentions the tags and words like "went wrong" in
 * component descriptions, so the last opening tag, not the first, starts the
 * block that carries the question.
 */
function questionIn(prompt: string): string {
  const start = prompt.lastIndexOf('<untrusted_question>');
  if (start === -1) return '';
  const end = prompt.indexOf('</untrusted_question>', start);
  if (end === -1) return '';
  return prompt.slice(start + '<untrusted_question>'.length, end).toLowerCase();
}

/** Maps the question in the user turn to the program the journeys expect. */
function programFor(prompt: string): string {
  const question = questionIn(prompt);
  const asksParsing = question.includes('went wrong') || question.includes('go wrong');
  // The demo's first typed question asks for two things at once.
  if (question.includes('most files') && asksParsing) {
    return PROGRAMS.combined;
  }
  if (question.includes('largest islands')) return PROGRAMS.largest;
  if (question.includes('depend on')) return PROGRAMS.dependents;
  if (asksParsing) return PROGRAMS.diagnostics;
  if (question.includes('shared by the most')) return PROGRAMS.shared;
  if (question.includes('split by ecosystem')) return PROGRAMS.breakdown;
  if (question.includes('packages exist')) return PROGRAMS.packages;
  return PROGRAMS.stat;
}

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
  totalTokens: 11,
} as const;

/**
 * Streams a fixed program in small chunks, like the real Gateway does. Pass a
 * program to override every question; the default dispatches per question.
 */
export function createFakeAskModel(
  program: string | ((prompt: string) => string) = programFor,
): MockLanguageModelV3 {
  const failedOnce = new Set<string>();
  const programForPrompt = typeof program === 'string' ? () => program : program;

  return new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async (options) => {
      const prompt = JSON.stringify(options.prompt ?? []);
      const answer = programForPrompt(prompt);
      const slow = prompt.includes('slow');
      const failOnce = prompt.includes('fail once') && !failedOnce.has(prompt);
      if (failOnce) failedOnce.add(prompt);

      const deltas = answer.split(/(?<=\n)/).map((delta) => ({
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
