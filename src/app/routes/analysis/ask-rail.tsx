import { Renderer } from '@openuidev/react-lang';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AnalysisView } from '@/api/contracts';
import {
  AnswerFactsProvider,
  answerLibrary,
  dependencyQuestion,
  type GraphFocusRequest,
  packageNameQuestion,
  type QuestionKind,
  type QuestionRequest,
  questionFor,
  resolveQuestions,
  type TableRowRequest,
} from '@/modules/answer';
import { ApiError, askAnalysis, problemKind } from '@/modules/api';
import { useCredentialStore } from '@/modules/credential';
import { type ParsedGraph, useGraphUiStore } from '@/modules/graph';

/**
 * The docked Ask rail of the Graph workspace. Typed `Question`s stream an
 * `Answer program` from the model; fixed starters, follow-up chips and
 * table-row taps are answered locally with gitg-written programs and cost
 * no model call, so they keep working while Ask is rate-limited or
 * unavailable (M5.5 behaviour). Graph row taps resolve through the
 * `focusGraph`/`selectGraphNode` seams.
 */

const MAX_QUESTION_LENGTH = 300;

type AnswerStatus = 'ready' | 'streaming' | 'error' | 'cancelled';

interface RailAnswer {
  readonly id: number;
  readonly question: string;
  readonly program: string | null;
  readonly status: AnswerStatus;
  /** Who wrote the program: gitg for fixed templates, the model otherwise. */
  readonly source: 'gitg' | 'model';
  readonly error?: string;
}

interface Notice {
  readonly message: string;
}

/** `root = Stack([...])` plus one line per component, in declaration order. */
function program(components: ReadonlyArray<readonly [string, string]>): string {
  const names = components.map(([name]) => name).join(', ');
  const lines = components.map(([name, value]) => `${name} = ${value}`);
  return [`root = Stack([${names}])`, ...lines].join('\n');
}

/**
 * The fixed-template program for one question kind: every digit still comes
 * from a component reading the stored analysis or graph; these strings only
 * name components (and, for targeted kinds, the resolved target).
 */
function programForKind(kind: QuestionKind, target?: string): string {
  const quoted = target === undefined ? 'null' : JSON.stringify(target);
  switch (kind) {
    case 'hubs':
      return program([
        ['h', 'Heading("Most connected files")'],
        ['f', 'FocusGraph("hubs")'],
        ['t', 'HubFilesTable()'],
      ]);
    case 'communities':
      return program([
        ['h', 'Heading("Communities")'],
        ['t', 'CommunityTable()'],
      ]);
    case 'file-kinds':
      return program([
        ['h', 'Heading("Files by kind")'],
        ['t', 'FileKindBreakdown()'],
      ]);
    case 'packages':
      return program([
        ['h', 'Heading("Packages")'],
        ['t', 'PackageTable()'],
      ]);
    case 'shared-deps':
      return program([
        ['h', 'Heading("Most shared dependencies")'],
        ['t', 'TopDependencies()'],
      ]);
    case 'diagnostics':
      return program([
        ['h', 'Heading("Parsing diagnostics")'],
        ['f', 'FocusGraph("diagnostics")'],
        ['t', 'DiagnosticGroups()'],
      ]);
    case 'blast-radius':
      return program([
        ['h', 'Heading("Blast radius")'],
        ['f', `FocusGraph("blastRadius", ${quoted})`],
        ['t', `BlastRadiusTable(${quoted})`],
      ]);
    case 'package-deps':
      return program([
        ['h', 'Heading("Declared dependencies")'],
        ['f', `FocusGraph("package", ${quoted})`],
        ['t', `DependencyTable(null, null, null, ${quoted})`],
      ]);
  }
}

/** The fixed starter menu: whole-repository templates, no model call. */
const STARTER_KINDS: readonly QuestionKind[] = ['hubs', 'communities', 'file-kinds', 'diagnostics'];

/** The reset time: a relative wait plus the clock time it points at. */
function rateLimitedMessage(retryAfterSeconds: number | null): string {
  if (retryAfterSeconds === null) {
    return 'Ask has answered as many questions as it can right now. Try again shortly.';
  }
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  const resetAt = new Date(Date.now() + retryAfterSeconds * 1000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Ask has answered as many questions as it can right now. It resets in about ${minutes} ${
    minutes === 1 ? 'minute' : 'minutes'
  }, around ${resetAt}.`;
}

/** The rail-level notice for a failed Ask call, or `null` to show it on the entry. */
function globalNotice(error: ApiError): string | null {
  const kind = problemKind(error.code, error.status);
  if (kind === 'rate-limit') return rateLimitedMessage(error.retryAfterSeconds);
  if (kind === 'ask-unavailable') {
    return 'Ask is not available on this server right now. The rest of the summary still works.';
  }
  return null;
}

export function AskRail({
  view,
  graph = null,
  onFocusGraph,
}: {
  readonly view: AnalysisView;
  readonly graph?: ParsedGraph | null;
  readonly onFocusGraph?: (request: GraphFocusRequest) => void;
}): ReactNode {
  const hasToken = useCredentialStore((state) => state.hasToken);
  const selectGraphNode = useGraphUiStore((state) => state.selectNode);
  const [entries, setEntries] = useState<readonly RailAnswer[]>([]);
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [live, setLive] = useState('');
  const controllersRef = useRef(new Map<number, AbortController>());
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const askedQuestions = useMemo(() => new Set(entries.map((entry) => entry.question)), [entries]);
  const streaming = entries.some((entry) => entry.status === 'streaming');
  const starters = STARTER_KINDS.map((kind) => ({
    kind,
    question: questionFor(kind),
  })).filter((starter) => !askedQuestions.has(starter.question));

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    const latest = entries.at(-1);
    if (element !== null && latest !== undefined) element.scrollTop = element.scrollHeight;
  }, [entries]);

  const announce = useCallback((message: string): void => setLive(message), []);

  /** Answers from a gitg-written program: no model call, works under notices. */
  const askLocal = useCallback(
    (asked: string, localProgram: string): void => {
      const id = nextId.current++;
      setNotice(null);
      setEntries((current) => [
        ...current,
        { id, question: asked, program: localProgram, status: 'ready', source: 'gitg' },
      ]);
      announce(`Answer ready for “${asked}”.`);
    },
    [announce],
  );

  const askTemplate = useCallback(
    (request: QuestionRequest): void => {
      const resolved = resolveQuestions(graph, view, [
        { kind: request.kind, ...(request.target !== undefined ? { target: request.target } : {}) },
      ])[0];
      askLocal(
        resolved?.label ?? questionFor(request.kind, request.target),
        programForKind(request.kind, request.target),
      );
    },
    [askLocal, graph, view],
  );

  const askTableRow = useCallback(
    (request: TableRowRequest): void => {
      if (request.kind === 'package-dependencies') {
        askLocal(
          packageNameQuestion(request.packageName),
          program([
            ['h', 'Heading("Declared dependencies")'],
            ['t', `DependencyTable(null, null, null, ${JSON.stringify(request.packageName)})`],
          ]),
        );
        return;
      }
      askLocal(
        dependencyQuestion(request.dependencyName),
        program([
          ['h', 'Heading("Dependents")'],
          ['t', `DependencyTable(${JSON.stringify(request.dependencyName)})`],
        ]),
      );
    },
    [askLocal],
  );

  const ask = useCallback(
    async (raw: string, replaceId?: number): Promise<void> => {
      const trimmed = raw.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_LENGTH) return;

      const id = replaceId ?? nextId.current++;
      controllersRef.current.get(id)?.abort();
      const controller = new AbortController();
      controllersRef.current.set(id, controller);
      setNotice(null);

      if (replaceId === undefined) {
        setEntries((current) => [
          ...current,
          { id, question: trimmed, program: null, status: 'streaming', source: 'model' },
        ]);
      } else {
        setEntries((current) =>
          current.map((entry) =>
            entry.id === id
              ? { ...entry, program: null, status: 'streaming', source: 'model', error: undefined }
              : entry,
          ),
        );
      }

      const update = (patch: Partial<RailAnswer>): void => {
        setEntries((current) =>
          current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
        );
      };

      try {
        const response = await askAnalysis(view.id, trimmed, { signal: controller.signal });
        const body = response.body;
        if (body === null) throw new Error('Ask returned no answer stream.');
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let programText = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          programText += decoder.decode(chunk.value, { stream: true });
          update({ program: programText });
        }
        programText += decoder.decode();
        update({ program: programText, status: 'ready' });
        announce(`Answer ready for “${trimmed}”.`);
      } catch (error) {
        if (controller.signal.aborted) {
          update({ status: 'cancelled' });
          announce(`Answer stopped for “${trimmed}”.`);
          return;
        }
        if (error instanceof ApiError) {
          const failure = globalNotice(error);
          if (failure !== null) {
            setEntries((current) => current.filter((entry) => entry.id !== id));
            setNotice({ message: failure });
            announce(failure);
            return;
          }
          update({ status: 'error', error: error.message });
          return;
        }
        update({
          status: 'error',
          error: 'Ask could not finish that answer. Try the question again.',
        });
      } finally {
        if (controllersRef.current.get(id) === controller) controllersRef.current.delete(id);
      }
    },
    [announce, view.id],
  );

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (question.trim().length === 0) {
      announce('Type a question first.');
      return;
    }
    const asked = question;
    setQuestion('');
    void ask(asked);
  }

  function onCancel(): void {
    for (const controller of controllersRef.current.values()) controller.abort();
  }

  if (hasToken) {
    return (
      <aside aria-label="Ask gitg" className="flex h-full flex-col">
        <p className="text-[var(--card-muted)] text-sm">
          Ask gitg is public-only, so it is hidden while a GitHub token is in use. The graph still
          works.
        </p>
        <span aria-live="polite" className="sr-only">
          {live}
        </span>
      </aside>
    );
  }

  return (
    <aside aria-label="Ask gitg" className="flex h-full min-h-0 flex-col">
      <form onSubmit={onSubmit} className="flex gap-2">
        <label className="sr-only" htmlFor="ask-question">
          Ask a question about this analysis
        </label>
        <input
          id="ask-question"
          type="text"
          value={question}
          maxLength={MAX_QUESTION_LENGTH}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Ask about this repository…"
          aria-describedby="ask-count"
          className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-3.5 py-2.5 text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
        />
        {streaming ? (
          <button
            type="button"
            onClick={onCancel}
            aria-label="Stop answering"
            className="min-h-11 rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-4 font-medium text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={question.trim().length === 0}
            className="min-h-11 rounded-full bg-[var(--accent)] px-4 font-medium text-[var(--accent-ink)] transition-[opacity] duration-[140ms] ease-[var(--ease)] disabled:opacity-50"
          >
            Ask
          </button>
        )}
      </form>
      <p id="ask-count" className="mt-1.5 text-right text-xs tabular-nums">
        <span className="inline-block rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-2 py-0.5 text-[var(--fg)]">
          {question.length}/{MAX_QUESTION_LENGTH}
        </span>
      </p>

      {starters.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Suggested questions">
          {starters.map((starter) => (
            <li key={starter.kind}>
              <button
                type="button"
                onClick={() => askLocal(starter.question, programForKind(starter.kind))}
                className="inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-[var(--card-ink)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
              >
                {starter.question}
              </button>
            </li>
          ))}
        </ul>
      )}

      {notice !== null && (
        <p
          role="alert"
          className="mt-3 rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3.5 py-3 text-[var(--warn)] text-sm"
        >
          {notice.message}
        </p>
      )}

      <div ref={scrollRef} className="mt-3 min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {entries.map((entry) => (
          <article
            key={entry.id}
            aria-label={`Answer: ${entry.question}`}
            className="rounded-[var(--radius-sm)] border border-[var(--card-line)] px-4 py-3"
          >
            <p className="text-[var(--card-muted)] text-xs">
              {entry.source === 'gitg' ? 'Written by gitg' : 'Written by the model'}
            </p>
            <h3 className="font-medium text-[var(--card-ink)] [overflow-wrap:anywhere]">
              {entry.question}
            </h3>
            {entry.status === 'streaming' && (
              <p className="mt-1 text-[var(--card-muted)] text-sm">Thinking…</p>
            )}
            {entry.status === 'cancelled' && (
              <p className="mt-1 text-[var(--card-muted)] text-sm">Answer stopped.</p>
            )}
            {entry.status === 'error' && (
              <div className="mt-1">
                <p className="text-[var(--danger)] text-sm">{entry.error}</p>
                <button
                  type="button"
                  onClick={() => void ask(entry.question, entry.id)}
                  className="mt-2 inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-[var(--card-ink)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
                >
                  Try again
                </button>
              </div>
            )}
            {entry.program !== null && entry.program.length > 0 && (
              <div className="mt-3">
                <AnswerFactsProvider
                  view={view}
                  graph={graph}
                  ask={(next) => void ask(next)}
                  askTemplate={askTemplate}
                  askTableRow={askTableRow}
                  asked={askedQuestions}
                  {...(onFocusGraph ? { focusGraph: onFocusGraph } : {})}
                  selectGraphNode={(nodeId) => selectGraphNode(nodeId)}
                >
                  <Renderer
                    response={entry.program}
                    library={answerLibrary}
                    isStreaming={entry.status === 'streaming'}
                  />
                </AnswerFactsProvider>
                {entry.status === 'ready' && (
                  <details className="mt-2 text-[var(--card-muted)] text-xs">
                    <summary className="inline-flex min-h-11 cursor-pointer items-center">
                      Show the program
                    </summary>
                    <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-[var(--radius-sm)] bg-[var(--accent-soft)] p-2 text-[var(--card-ink)]">
                      {entry.program}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </article>
        ))}
        {entries.length === 0 && notice === null && (
          <p className="text-[var(--card-muted)] text-sm">
            Ask about counts, packages, dependencies or diagnostics. Answers read every fact from
            the stored analysis.
          </p>
        )}
      </div>

      <span aria-live="polite" className="sr-only">
        {live}
      </span>
    </aside>
  );
}
