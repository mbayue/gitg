import { Renderer } from '@openuidev/react-lang';
import { MAX_PREVIOUS_PROGRAM_LENGTH, MAX_QUESTION_LENGTH } from '@shared/ask-limits';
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
  type AnswerGarden,
  answerLibrary,
  answerProgram,
  checkAnswer,
  dependencyQuestion,
  type GraphFocusRequest,
  packageNameQuestion,
  programForKind,
  type QuestionRequest,
  questionFor,
  resolveQuestions,
  suggestedQuestions,
  type TableRowRequest,
} from '@/modules/answer';
import { ApiError, type AskPrevious, askAnalysis, problemKind } from '@/modules/api';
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

type AnswerStatus = 'ready' | 'streaming' | 'blank' | 'error' | 'cancelled';

interface RailAnswer {
  readonly id: number;
  readonly question: string;
  readonly program: string | null;
  readonly status: AnswerStatus;
  /** Who wrote the program: gitg for fixed templates, the model otherwise. */
  readonly source: 'gitg' | 'model';
  /**
   * The program names something gitg read from the stored analysis (a selected
   * file, a tapped row). It must not travel to the model with a follow-up
   * (ADR 0009, ADR 0012).
   */
  readonly namesStoredTarget?: boolean;
  /** The answer this question followed up on, kept so a retry asks the same thing. */
  readonly previous?: AskPrevious;
  readonly error?: string;
}

const BLANK_ANSWER = 'gitg could not turn that into an answer.';
const BLANK_ANSWER_HINT = 'Try other words, or pick a suggested question.';

interface Notice {
  readonly message: string;
}

/**
 * What a typed question may follow up on: the newest answer, when it is on
 * screen and holds only what the person typed or gitg's fixed wording. An
 * older answer is never used instead, because the person is not looking at it.
 */
function followableAnswer(entry: RailAnswer | undefined): AskPrevious | null {
  if (entry === undefined || entry.status !== 'ready' || entry.program === null) return null;
  if (entry.namesStoredTarget === true) return null;
  // The route takes line feeds and no other control character; a model may
  // still have written a tab or a carriage return between statements.
  const program = entry.program
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n]|[\u2028\u2029]/gu, ' ');
  if (program.length > MAX_PREVIOUS_PROGRAM_LENGTH) return null;
  return { question: entry.question, program };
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
function globalNotice(error: ApiError, surface: 'graph' | 'garden'): string | null {
  const kind = problemKind(error.code, error.status);
  if (kind === 'rate-limit') return rateLimitedMessage(error.retryAfterSeconds);
  if (kind === 'ask-unavailable') {
    return `Ask is not available right now. You can keep exploring the ${surface}.`;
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
  garden,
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
  /** Given when the rail stands beside flowers instead of the graph. */
  readonly garden?: AnswerGarden;
}): ReactNode {
  const hasToken = useCredentialStore((state) => state.hasToken);
  const surface = garden === undefined ? 'graph' : 'garden';
  const [entries, setEntries] = useState<readonly RailAnswer[]>([]);
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [live, setLive] = useState('');
  const controllersRef = useRef(new Map<number, AbortController>());
  const nextId = useRef(1);
  /** The answer the person chose not to follow up on. */
  const [unlinkedId, setUnlinkedId] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const revealRef = useRef<{ id: number | null; done: boolean }>({ id: null, done: false });

  const askedQuestions = useMemo(() => new Set(entries.map((entry) => entry.question)), [entries]);
  const latest = entries.at(-1);
  const followUp =
    latest !== undefined && latest.id !== unlinkedId ? followableAnswer(latest) : null;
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
      const inset = 8 + (Number.parseFloat(getComputedStyle(last).scrollMarginTop) || 0);
      scroller.scrollTop += offset() - inset;
      if (Math.abs(offset() - inset) < 2) reveal.done = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [entries]);

  const announce = useCallback((message: string): void => setLive(message), []);

  /** Answers from a gitg-written program: no model call, works under notices. */
  const askLocal = useCallback(
    (asked: string, localProgram: string, namesStoredTarget: boolean): void => {
      const id = nextId.current++;
      onActivity?.();
      setNotice(null);
      setEntries((current) => [
        ...current,
        {
          id,
          question: asked,
          program: localProgram,
          status: 'ready',
          source: 'gitg',
          namesStoredTarget,
        },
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
        request.target !== undefined,
      );
    },
    [askLocal, graph, view],
  );

  const askTableRow = useCallback(
    (request: TableRowRequest): void => {
      if (request.kind === 'package-dependencies') {
        askLocal(
          packageNameQuestion(request.packageName),
          answerProgram([
            ['h', 'Heading("Declared dependencies")'],
            ['$kind', '""'],
            ['pick', 'FilterBy("dependency-kind", $kind)'],
            ['t', `DependencyTable(null, $kind, null, ${JSON.stringify(request.packageName)})`],
          ]),
          true,
        );
        return;
      }
      askLocal(
        dependencyQuestion(request.dependencyName),
        answerProgram([
          ['h', 'Heading("Dependents")'],
          ['$kind', '""'],
          ['pick', 'FilterBy("dependency-kind", $kind)'],
          ['t', `DependencyTable(${JSON.stringify(request.dependencyName)}, $kind)`],
        ]),
        true,
      );
    },
    [askLocal],
  );

  const ask = useCallback(
    async (raw: string, previous?: AskPrevious, replaceId?: number): Promise<void> => {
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
          {
            id,
            question: trimmed,
            program: null,
            status: 'streaming',
            source: 'model',
            ...(previous !== undefined ? { previous } : {}),
          },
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
        const response = await askAnalysis(view.id, trimmed, {
          signal: controller.signal,
          ...(previous !== undefined ? { previous } : {}),
        });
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
        // The renderer drops what it cannot show, so prose or a broken program
        // would end as an empty space under the question.
        if (!checkAnswer(programText).usable) {
          update({ program: null, status: 'blank' });
          announce(`${BLANK_ANSWER} ${BLANK_ANSWER_HINT}`);
          return;
        }
        update({ program: programText, status: 'ready' });
        announce(`Answer ready for “${trimmed}”.`);
      } catch (error) {
        if (controller.signal.aborted) {
          update({ status: 'cancelled' });
          announce(`Answer stopped for “${trimmed}”.`);
          return;
        }
        if (error instanceof ApiError) {
          const failure = globalNotice(error, surface);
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
    [announce, onActivity, surface, view.id],
  );

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (question.trim().length === 0) {
      announce('Type a question first.');
      return;
    }
    const asked = question;
    setQuestion('');
    void ask(asked, followUp ?? undefined);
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
          Ask gitg is public-only, so it is hidden while a GitHub token is in use. The {surface}{' '}
          still works.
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
          ref={inputRef}
          id="ask-question"
          name="question"
          type="text"
          value={question}
          maxLength={MAX_QUESTION_LENGTH}
          autoComplete="off"
          onFocus={() => onActivity?.()}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Ask about this repository…"
          aria-describedby={
            followUp === null ? 'ask-privacy ask-count' : 'ask-follow-up ask-privacy ask-count'
          }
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
      {followUp !== null && latest !== undefined && (
        <div className="mt-1.5 flex items-center justify-between gap-3 text-sm text-[var(--wb-muted)]">
          <p id="ask-follow-up" className="min-w-0 truncate">
            Following up on <span className="text-[var(--wb-ink)]">“{followUp.question}”</span>
          </p>
          <button
            type="button"
            onClick={() => {
              setUnlinkedId(latest.id);
              announce('Your next question starts fresh.');
              inputRef.current?.focus();
            }}
            className="-mr-2 inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-sm)] px-2 font-medium text-[var(--wb-ink)] underline underline-offset-2 hover:bg-[var(--wb-panel)] focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:outline-offset-2"
          >
            Start fresh
          </button>
        </div>
      )}
      <div className="mt-1.5 flex items-start justify-between gap-3 text-sm text-[var(--wb-muted)]">
        <p id="ask-privacy">
          Typed questions, the answer you follow up on and a short summary go to an AI provider.
        </p>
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
                    askLocal(
                      starter.question,
                      programForKind(starter.kind, starter.target),
                      starter.target !== undefined,
                    )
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
            {garden !== undefined ? (
              <h2 className="mt-0.5 text-body font-medium text-[var(--wb-ink)] [overflow-wrap:anywhere]">
                {entry.question}
              </h2>
            ) : (
              <h3 className="mt-0.5 text-body font-medium text-[var(--wb-ink)] [overflow-wrap:anywhere]">
                {entry.question}
              </h3>
            )}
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
            {(entry.status === 'error' || entry.status === 'blank') && (
              <div className="mt-1.5">
                {entry.status === 'blank' ? (
                  <p className="text-sm text-[var(--wb-ink)]">
                    {BLANK_ANSWER}{' '}
                    <span className="text-[var(--wb-muted)]">{BLANK_ANSWER_HINT}</span>
                  </p>
                ) : (
                  <p className="text-sm text-[var(--danger)]">{entry.error}</p>
                )}
                <button
                  type="button"
                  onClick={() => void ask(entry.question, entry.previous, entry.id)}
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
                  {...(garden ? { garden: { ...garden, isTitled: entry.source === 'gitg' } } : {})}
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
