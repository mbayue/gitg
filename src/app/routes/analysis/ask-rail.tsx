import { Renderer } from '@openuidev/react-lang';
import { MAX_QUESTION_LENGTH } from '@shared/ask-limits';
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
  suggestedQuestions,
  type TableRowRequest,
} from '@/modules/answer';
import { ApiError, askAnalysis, problemKind } from '@/modules/api';
import { useCredentialStore } from '@/modules/credential';
import type { ParsedGraph } from '@/modules/graph';

/**
 * The docked Ask rail of the Graph workspace. Typed `Question`s stream an
 * `Answer program` from the model; fixed starters, follow-up chips and
 * table-row taps are answered locally with gitg-written programs and cost
 * no model call, so they keep working while Ask is rate-limited or
 * unavailable (M5.5 behaviour). Graph row taps resolve through the
 * `focusGraph`/`selectGraphNode` seams.
 */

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
        ['h', 'Heading("Analysis diagnostics")'],
        ['f', 'FocusGraph("diagnostics")'],
        ['t', 'DiagnosticGroups()'],
      ]);
    case 'blast-radius':
      return program([
        ['h', 'Heading("Blast radius")'],
        ['t', `BlastRadiusTable(${quoted})`],
      ]);
    case 'importers':
      return program([
        ['h', 'Heading("Direct importers")'],
        ['t', `ImportersTable(${quoted})`],
      ]);
    case 'package-deps':
      return program([
        ['h', 'Heading("Declared dependencies")'],
        ['f', `FocusGraph("package", ${quoted})`],
        ['t', `DependencyTable(null, null, null, ${quoted})`],
      ]);
  }
}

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
    return 'Ask is not available right now. You can keep exploring the graph.';
  }
  return null;
}

export function AskRail({
  view,
  graph = null,
  selectedNodeId = null,
  onFocusGraph,
  onSelectNode,
  onOpenBlastView,
  onActivity,
}: {
  readonly view: AnalysisView;
  readonly graph?: ParsedGraph | null;
  /** The `Graph` `Workspace` selection the suggestions follow (ADR 0011). */
  readonly selectedNodeId?: string | null;
  readonly onFocusGraph?: (request: GraphFocusRequest) => void;
  readonly onSelectNode: (nodeId: string) => void;
  /**
   * Opens the workspace's blast radius view for one graph node (the Blast
   * radius answer's action). Omitted on surfaces with no such view.
   */
  readonly onOpenBlastView?: (nodeId: string) => void;
  readonly onActivity?: () => void;
}): ReactNode {
  const hasToken = useCredentialStore((state) => state.hasToken);
  const [entries, setEntries] = useState<readonly RailAnswer[]>([]);
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [live, setLive] = useState('');
  const controllersRef = useRef(new Map<number, AbortController>());
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const revealRef = useRef<{ id: number | null; done: boolean }>({ id: null, done: false });

  const askedQuestions = useMemo(() => new Set(entries.map((entry) => entry.question)), [entries]);
  const streaming = entries.some((entry) => entry.status === 'streaming');
  // Selection-aware suggestions (ADR 0011): file-specific questions while a
  // file is selected, repository-wide ones otherwise. The click handler
  // captures the resolved target, so answers keep their own target when the
  // person changes the selection while reading.
  const suggested = useMemo(
    () => suggestedQuestions(graph, selectedNodeId),
    [graph, selectedNodeId],
  );
  const starters = suggested.questions
    .map((asked) => ({
      kind: asked.kind,
      question: asked.label,
      target: asked.target,
    }))
    .filter((starter) => !askedQuestions.has(starter.question));

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    const latest = entries.at(-1);
    if (element === null || latest === undefined) return;
    // Align each new answer's heading to the top of the rail, retrying as the
    // answer grows (a short "thinking" entry cannot scroll that far yet), and
    // stop once it has landed so later updates leave the reader's scroll alone.
    if (revealRef.current.id !== latest.id) revealRef.current = { id: latest.id, done: false };
    if (revealRef.current.done) return;
    const reveal = revealRef.current;
    // On desktop the answer list scrolls itself; in the mobile sheet the list
    // grows and the sheet scrolls. Wait a frame so a focus banner the answer
    // raises above the rail has already shifted the layout.
    const frame = requestAnimationFrame(() => {
      const outer = element.closest<HTMLElement>(
        '[data-rail-scroller], [data-short-rail-scroller]',
      );
      const scroller =
        outer !== null && getComputedStyle(outer).overflowY === 'auto' ? outer : element;
      const last = element.lastElementChild;
      if (last === null) return;
      const offset = (): number =>
        last.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset() - 8;
      if (Math.abs(offset() - 8) < 2) reveal.done = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [entries]);

  const announce = useCallback((message: string): void => setLive(message), []);

  /** Answers from a gitg-written program: no model call, works under notices. */
  const askLocal = useCallback(
    (asked: string, localProgram: string): void => {
      const id = nextId.current++;
      onActivity?.();
      setNotice(null);
      setEntries((current) => [
        ...current,
        { id, question: asked, program: localProgram, status: 'ready', source: 'gitg' },
      ]);
      announce(`Answer ready for “${asked}”.`);
    },
    [announce, onActivity],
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
      onActivity?.();
      setNotice(null);
      announce(`Thinking about “${trimmed}”…`);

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
          announce(error.message);
          return;
        }
        const fallback = 'Ask could not finish that answer. Try the question again.';
        update({
          status: 'error',
          error: fallback,
        });
        announce(fallback);
      } finally {
        if (controllersRef.current.get(id) === controller) controllersRef.current.delete(id);
      }
    },
    [announce, onActivity, view.id],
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
      <aside
        aria-label="Ask gitg"
        className="@container flex h-full min-h-0 flex-col [@media(max-height:520px)]:h-auto"
      >
        <p className="rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--wb-surface)] px-3.5 py-3 text-sm text-[var(--wb-muted)]">
          Ask gitg is public-only, so it is hidden while a GitHub token is in use. The graph still
          works.
        </p>
        <span aria-live="polite" aria-atomic="true" className="sr-only">
          {live}
        </span>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Ask gitg"
      className="@container flex h-full min-h-0 flex-col [@media(max-height:520px)]:h-auto"
    >
      <form onSubmit={onSubmit} className="flex gap-2">
        <label className="sr-only" htmlFor="ask-question">
          Ask a question about this analysis
        </label>
        <input
          id="ask-question"
          name="question"
          type="text"
          value={question}
          maxLength={MAX_QUESTION_LENGTH}
          autoComplete="off"
          onFocus={() => onActivity?.()}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Ask about this repository…"
          aria-describedby="ask-privacy ask-count"
          className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3.5 py-2 text-sm text-[var(--wb-ink)] placeholder:text-[var(--wb-muted)]"
        />
        {streaming ? (
          <button
            type="button"
            onClick={onCancel}
            aria-label="Stop answering"
            className="min-h-11 shrink-0 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-4 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={question.trim().length === 0}
            className="min-h-11 shrink-0 rounded-[var(--radius-sm)] bg-[var(--wb-accent)] px-4 text-sm font-medium text-[var(--wb-accent-ink)] transition-[opacity,transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100 disabled:opacity-50"
          >
            Ask
          </button>
        )}
      </form>
      <div className="mt-1.5 flex items-start justify-between gap-3 text-sm text-[var(--wb-muted)]">
        <p id="ask-privacy">Typed questions and a short summary go to an AI provider.</p>
        <p id="ask-count" className="shrink-0 tabular-nums">
          {question.length}/{MAX_QUESTION_LENGTH}
        </p>
      </div>

      {starters.length > 0 && (
        <div className="mt-2.5">
          {suggested.subject !== null && (
            <p className="mb-1.5 text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]">
              About{' '}
              <span translate="no" className="font-mono text-[var(--wb-ink)]">
                {suggested.subject}
              </span>
            </p>
          )}
          <ul className="flex flex-wrap gap-1.5" aria-label="Suggested questions">
            {starters.map((starter) => (
              <li key={starter.kind}>
                <button
                  type="button"
                  onClick={() =>
                    askLocal(starter.question, programForKind(starter.kind, starter.target))
                  }
                  className="inline-flex min-h-11 max-w-full items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 py-1.5 text-left text-sm text-[var(--wb-ink)] [overflow-wrap:anywhere] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
                >
                  {starter.question}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notice !== null && (
        <p
          role="alert"
          className="mt-3 rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--warn-soft)] px-3.5 py-3 text-sm text-[var(--warn)]"
        >
          {notice.message}
        </p>
      )}

      <div
        ref={scrollRef}
        className="wb-scroll mt-3 min-h-0 flex-1 divide-y divide-[var(--wb-line)] overflow-y-auto overscroll-contain pr-1"
      >
        {entries.map((entry) => (
          <article
            key={entry.id}
            aria-label={`Answer: ${entry.question}`}
            className="py-3.5 first:pt-0"
          >
            <p className="text-sm text-[var(--wb-muted)]">
              {entry.source === 'gitg' ? 'Instant answer' : 'AI answer'}
            </p>
            <h3 className="mt-0.5 text-body font-medium text-[var(--wb-ink)] [overflow-wrap:anywhere]">
              {entry.question}
            </h3>
            {entry.status === 'streaming' && (
              <p className="mt-1.5 flex items-center gap-2 text-sm text-[var(--wb-muted)]">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-[var(--wb-accent)] animate-pulse motion-reduce:animate-none"
                />
                Thinking…
              </p>
            )}
            {entry.status === 'cancelled' && (
              <p className="mt-1.5 text-sm text-[var(--wb-muted)]">Answer stopped.</p>
            )}
            {entry.status === 'error' && (
              <div className="mt-1.5">
                <p className="text-sm text-[var(--danger)]">{entry.error}</p>
                <button
                  type="button"
                  onClick={() => void ask(entry.question, entry.id)}
                  className="mt-2 inline-flex min-h-11 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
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
                  selectGraphNode={onSelectNode}
                  {...(onOpenBlastView ? { openBlastView: onOpenBlastView } : {})}
                >
                  <Renderer
                    response={entry.program}
                    library={answerLibrary}
                    isStreaming={entry.status === 'streaming'}
                  />
                </AnswerFactsProvider>
                {entry.status === 'ready' && (
                  <details className="mt-2 text-sm text-[var(--wb-muted)]">
                    <summary className="inline-flex min-h-11 cursor-pointer items-center">
                      View answer details
                    </summary>
                    <pre
                      translate="no"
                      className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--wb-surface)] p-2.5 text-sm text-[var(--wb-ink)]"
                    >
                      {entry.program}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </article>
        ))}
        {entries.length === 0 && notice === null && (
          <p className="py-1 text-sm text-[var(--wb-muted)]">
            Ask about counts, packages, dependencies or diagnostics. Answers read every fact from
            the stored analysis.
          </p>
        )}
      </div>

      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {live}
      </span>
    </aside>
  );
}
