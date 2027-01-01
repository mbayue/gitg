import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

/**
 * The fake Ask model for the offline browser suite. The production server never
 * builds or imports it: only `e2e/server.ts` passes it to `createApp`.
 *
 * Only typed questions reach the model: starters, table rows, follow-up chips
 * and the actions of an answer are gitg-written templates that make no model call.
 * Each typed question the journeys need is matched by its text in the user
 * turn and gets its own fixed `Answer program`: a two-part question gets a
 * `FocusGraph` plus two tables, "blast radius" a `FocusGraph` plus a table,
 * "depend on" a dependents table, and any other question a Stat plus
 * follow-up chips. The communities, file kinds, most-connected and parsing
 * programs answer those questions when they are typed by hand against the e2e
 * server. The programs carry no repository facts: the components read the
 * stored analysis and graph themselves (ADR 0009).
 *
 * A question containing "slow" streams slowly enough to press Stop, and one
 * containing "write prose" is answered with a sentence instead of a program.
 * "only the dev ones" narrows the dependents table, but only when the turn
 * carries an earlier answer; asked fresh, it gets the default program. One
 * containing "fail once" breaks mid-stream on its first attempt so the rail's
 * retry can be driven.
 */

const PROGRAMS = {
  /** The default for a typed question: one count and two follow-up chips. */
  stat: [
    'root = Stack([title, total, next])',
    'title = Heading("Files indexed")',
    'total = Stat("files")',
    'next = FollowUps([{kind: "diagnostics"}, {kind: "hubs"}])',
  ].join('\n'),

  /** A typed question about issues found during analysis. */
  diagnostics: [
    'root = Stack([title, groups, next])',
    'title = Heading("Analysis diagnostics")',
    'groups = DiagnosticGroups()',
    'next = FollowUps([{kind: "hubs"}])',
  ].join('\n'),

  /**
   * A typed question asking who depends on a dependency. Its CRLF line ends
   * prove a follow-up survives control characters a model may write.
   */
  dependents: [
    'root = Stack([title, rows, next])',
    'title = Heading("Dependents")',
    'rows = DependencyTable()',
    'next = FollowUps([{kind: "hubs"}])',
  ].join('\r\n'),

  /** A typed follow-up that narrows the table the person is looking at. */
  devOnly: [
    'root = Stack([title, pick, rows])',
    '$kind = "dev"',
    'title = Heading("Development dependencies")',
    'pick = FilterBy("dependency-kind", $kind)',
    'rows = DependencyTable(null, $kind)',
  ].join('\n'),

  /** Prose the renderer cannot show. */
  prose: 'Sorry, I would rather describe that in words.',

  /** A typed question that re-stages the graph: the most connected files. */
  hubs: [
    'root = Stack([focus, title, rows])',
    'focus = FocusGraph("hubs")',
    'title = Heading("Most connected files")',
    'rows = HubFilesTable()',
  ].join('\n'),

  /** A typed question measuring the blast radius of the top hub. */
  blast: [
    'root = Stack([focus, title, rows])',
    'focus = FocusGraph("blastRadius")',
    'title = Heading("Blast radius")',
    'rows = BlastRadiusTable()',
  ].join('\n'),

  /** A typed question about communities. */
  communities: [
    'root = Stack([title, rows])',
    'title = Heading("Communities")',
    'rows = CommunityTable()',
  ].join('\n'),

  /** A typed question about file kinds. */
  filekinds: [
    'root = Stack([title, rows])',
    'title = Heading("Files by kind")',
    'rows = FileKindBreakdown()',
  ].join('\n'),

  /** A typed question the model answers with a stage direction and two cards. */
  combined: [
    'root = Stack([focus, title, rows, diagnosticsTitle, groups])',
    'focus = FocusGraph("hubs")',
    'title = Heading("Most connected files")',
    'rows = HubFilesTable()',
    'diagnosticsTitle = Heading("Analysis diagnostics")',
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
  if (question.includes('write prose')) return PROGRAMS.prose;
  // Only a real block has a closing tag; the system prompt names the opening one.
  const followsUp = prompt.includes('</untrusted_previous>');
  if (followsUp && question.includes('only the dev ones')) return PROGRAMS.devOnly;
  const asksParsing =
    question.includes('went wrong') ||
    question.includes('go wrong') ||
    question.includes('issues') ||
    question.includes('diagnostics');
  // The demo's first typed question asks for two things at once.
  if ((question.includes('most files') || question.includes('most connected')) && asksParsing) {
    return PROGRAMS.combined;
  }
  if (question.includes('blast')) return PROGRAMS.blast;
  if (question.includes('communit')) return PROGRAMS.communities;
  if (question.includes('kinds of files')) return PROGRAMS.filekinds;
  if (question.includes('most connected')) return PROGRAMS.hubs;
  if (question.includes('depend on')) return PROGRAMS.dependents;
  if (asksParsing) return PROGRAMS.diagnostics;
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
            // Delay the error so the first delta is consumed first: an error
            // landing before it is retried internally by the AI SDK and the
            // client would see a successful answer instead of a broken stream.
            chunkDelayInMs: slow ? 350 : 250,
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
          initialDelayInMs: slow ? 700 : 0,
          chunkDelayInMs: slow ? 500 : 1,
        }),
        warnings: [],
      };
    },
  });
}
