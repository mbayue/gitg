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
import { AnswerFactsProvider, answerLibrary, type GraphFocusRequest } from '@/modules/answer';
import { ApiError, askAnalysis, problemKind } from '@/modules/api';
import { useCredentialStore } from '@/modules/credential';
import { useGraphUiStore } from '@/modules/graph';

/**
 * The docked Ask rail of the Graph workspace (walking skeleton): the
 * `Question` input stays pinned at the top, typed questions stream an
 * `Answer program` rendered by the committed library, and graph row taps
 * resolve locally through the `focusGraph`/`selectGraphNode` seams (zero
 * model calls). Stage-direction camera flights land with the FocusGraph
 * slice; this rail already forwards every direction to the workspace.
 */

const MAX_QUESTION_LENGTH = 300;

const STARTERS: readonly string[] = [
  'Which files are the biggest hubs?',
  'What went wrong during parsing?',
  'Which packages depend on each other most?',
];

type AnswerStatus = 'ready' | 'streaming' | 'error' | 'cancelled';

interface RailAnswer {
  readonly id: number;
  readonly question: string;
  readonly program: string | null;
  readonly status: AnswerStatus;
  readonly error?: string;
}

interface Notice {
  readonly message: string;
}

export function AskRail({
  view,
  onFocusGraph,
}: {
  readonly view: AnalysisView;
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
          { id, question: trimmed, program: null, status: 'streaming' },
        ]);
      } else {
        setEntries((current) =>
          current.map((entry) =>
            entry.id === id
              ? { ...entry, program: null, status: 'streaming', error: undefined }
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
        let program = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          program += decoder.decode(chunk.value, { stream: true });
          update({ program });
        }
        program += decoder.decode();
        update({ program, status: 'ready' });
        announce(`Answer ready for “${trimmed}”.`);
      } catch (error) {
        if (controller.signal.aborted) {
          update({ status: 'cancelled' });
          announce(`Answer stopped for “${trimmed}”.`);
          return;
        }
        if (error instanceof ApiError) {
          const kind = problemKind(error.code, error.status);
          if (kind === 'rate-limit' || kind === 'ask-unavailable') {
            setEntries((current) => current.filter((entry) => entry.id !== id));
            setNotice({ message: error.message });
            announce(error.message);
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
          Ask gitg is public-only, so it is hidden while a GitHub token is in use. The graph above
          still works.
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
          className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-3.5 py-2.5 text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
        />
        {streaming ? (
          <button
            type="button"
            onClick={onCancel}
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

      {entries.length === 0 && (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Suggested questions">
          {STARTERS.filter((starter) => !askedQuestions.has(starter)).map((starter) => (
            <li key={starter}>
              <button
                type="button"
                onClick={() => void ask(starter)}
                className="inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-[var(--card-ink)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
              >
                {starter}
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
            className="rounded-[var(--radius-sm)] border border-[var(--card-line)] px-4 py-3"
          >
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
            {entry.program !== null && (
              <div className="mt-3">
                <AnswerFactsProvider
                  view={view}
                  ask={(next) => void ask(next)}
                  asked={askedQuestions}
                  {...(onFocusGraph ? { focusGraph: onFocusGraph } : {})}
                  selectGraphNode={(nodeId) => selectGraphNode(nodeId)}
                >
                  <Renderer response={entry.program} library={answerLibrary} />
                </AnswerFactsProvider>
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
