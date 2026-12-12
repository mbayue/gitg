import { Renderer } from '@openuidev/react-lang';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AnalysisView } from '@/api/contracts';
import { AnswerFactsProvider, answerLibrary } from '@/modules/answer';
import { ApiError, askAnalysis, problemKind } from '@/modules/api';

/**
 * The minimal Ask panel: a bar under the summary's stats that opens a side
 * panel on desktop and a full-height sheet on a phone. One question at a time;
 * each answer streams in and stays in this visit's feed.
 */

const MAX_QUESTION_LENGTH = 300;

const STARTER_QUESTIONS = [
  'How many files were indexed?',
  'How many packages are there?',
  'How many dependencies are declared?',
  'How many diagnostics were reported?',
] as const;

type EntryStatus = 'streaming' | 'done' | 'error' | 'cancelled';

interface AnswerEntry {
  readonly id: number;
  readonly question: string;
  readonly program: string;
  readonly status: EntryStatus;
  readonly error?: string;
}

function failureMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (
      error.retryAfterSeconds !== null &&
      problemKind(error.code, error.status) === 'rate-limit'
    ) {
      const minutes = Math.max(1, Math.ceil(error.retryAfterSeconds / 60));
      return `${error.message} Try again in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
    }
    return error.message;
  }
  return 'Ask could not finish that answer. Try the question again.';
}

export function AskBar({ view }: { readonly view: AnalysisView }): ReactNode {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-5 flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-4 text-left transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--accent-soft)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
      >
        <span className="font-semibold text-[var(--card-ink)]">Ask gitg</span>
        <span className="text-[var(--card-muted)] text-sm">
          Ask about counts, packages or diagnostics
        </span>
      </button>
    );
  }
  return <AskPanel view={view} onClose={() => setOpen(false)} />;
}

function AskPanel({
  view,
  onClose,
}: {
  readonly view: AnalysisView;
  readonly onClose: () => void;
}): ReactNode {
  const [question, setQuestion] = useState('');
  const [entries, setEntries] = useState<readonly AnswerEntry[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const nextId = useRef(1);
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setActiveId(null);
    setEntries((current) =>
      current.map((entry) =>
        entry.status === 'streaming' ? { ...entry, status: 'cancelled' } : entry,
      ),
    );
  }, []);

  // A closing panel must not leave a provider request running.
  useEffect(() => () => controllerRef.current?.abort(), []);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_LENGTH) return;
      if (controllerRef.current !== null) controllerRef.current.abort();

      const id = nextId.current++;
      const controller = new AbortController();
      controllerRef.current = controller;
      setActiveId(id);
      setEntries((current) => [
        ...current,
        { id, question: trimmed, program: '', status: 'streaming' },
      ]);
      setQuestion('');

      const update = (patch: Partial<AnswerEntry>): void => {
        setEntries((current) =>
          current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
        );
      };

      try {
        const response = await askAnalysis(view.id, trimmed, { signal: controller.signal });
        const body = response.body;
        if (body === null) {
          update({ status: 'error', error: 'Ask could not finish that answer.' });
          return;
        }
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
        update({ program, status: 'done' });
      } catch (error) {
        if (controller.signal.aborted) {
          update({ status: 'cancelled' });
        } else {
          update({ status: 'error', error: failureMessage(error) });
        }
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
        setActiveId((current) => (current === id ? null : current));
      }
    },
    [view.id],
  );

  useEffect(() => {
    if (entries.length === 0) return;
    const feed = feedRef.current;
    if (feed !== null) feed.scrollTop = feed.scrollHeight;
  }, [entries.length]);

  // The dialog owns focus on open; `autoFocus` is not safe inside a portal.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void send(question);
  }

  const streaming = activeId !== null;

  // The summary animates with a transform, which would make a fixed child
  // position against the card. The sheet belongs to the viewport instead.
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-stretch sm:justify-end">
      <button
        type="button"
        aria-label="Close Ask"
        onClick={onClose}
        className="absolute inset-0 bg-[rgba(8,20,30,0.28)] sm:bg-transparent"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="ask-title"
        className="relative flex h-[92dvh] w-full flex-col rounded-t-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card-solid)] text-[var(--card-ink)] shadow-[var(--shadow)] sm:h-full sm:w-[27rem] sm:rounded-none sm:border-y-0 sm:border-r-0"
      >
        <header className="flex items-start justify-between gap-3 border-[var(--card-line)] border-b px-4 py-3">
          <div>
            <h2 id="ask-title" className="font-semibold text-[1.125rem] tracking-[-0.01em]">
              Ask gitg
            </h2>
            <p className="text-[var(--card-muted)] text-sm">
              Answers read from this analysis. Your question and a short summary go to an AI
              provider.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--card-line)] px-3 text-[var(--card-muted)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
          >
            Close
          </button>
        </header>

        <div
          ref={feedRef}
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 py-4 [scrollbar-width:thin] [scrollbar-color:var(--scroll-thumb)_transparent]"
        >
          {entries.length === 0 ? (
            <div>
              <p className="mb-3 text-[var(--card-muted)] text-sm">
                Start with a question, or tap one:
              </p>
              <ul className="flex flex-wrap gap-2">
                {STARTER_QUESTIONS.map((starter) => (
                  <li key={starter}>
                    <button
                      type="button"
                      onClick={() => void send(starter)}
                      className="inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-left text-[var(--card-ink)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
                    >
                      {starter}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {entries.map((entry) => (
            <article key={entry.id} className="flex flex-col gap-2">
              <p className="font-medium text-[var(--card-muted)] text-sm [overflow-wrap:anywhere]">
                {entry.question}
              </p>
              {entry.status === 'streaming' && entry.program.length === 0 ? (
                <p role="status" className="text-[var(--card-muted)] text-sm">
                  Thinking…
                </p>
              ) : null}
              {entry.program.length > 0 ? (
                <AnswerFactsProvider view={view} ask={(next) => void send(next)}>
                  <Renderer
                    response={entry.program}
                    library={answerLibrary}
                    isStreaming={entry.status === 'streaming'}
                  />
                </AnswerFactsProvider>
              ) : null}
              {entry.status === 'error' ? (
                <div
                  role="alert"
                  className="rounded-[var(--radius-sm)] bg-[var(--danger-soft)] px-3 py-2"
                >
                  <p className="text-[var(--danger)] text-sm">{entry.error}</p>
                  <button
                    type="button"
                    onClick={() => void send(entry.question)}
                    className="mt-1 inline-flex min-h-9 items-center font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
                  >
                    Try again
                  </button>
                </div>
              ) : null}
              {entry.status === 'cancelled' ? (
                <p className="text-[var(--card-muted)] text-sm">Answer stopped.</p>
              ) : null}
            </article>
          ))}
        </div>

        <form
          onSubmit={onSubmit}
          className="border-[var(--card-line)] border-t px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <label htmlFor="ask-question" className="sr-only">
            Your question
          </label>
          <div className="flex items-end gap-2">
            <div className="flex min-h-11 flex-1 flex-col justify-center rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-3 focus-within:outline-2 focus-within:outline-[var(--accent)] focus-within:outline-offset-2">
              <input
                id="ask-question"
                name="question"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                maxLength={MAX_QUESTION_LENGTH}
                ref={inputRef}
                placeholder="Ask about this analysis…"
                autoComplete="off"
                className="h-9 w-full bg-transparent text-[var(--card-ink)] text-body outline-none placeholder:text-[var(--card-muted)]"
              />
            </div>
            {streaming ? (
              <button
                type="button"
                onClick={cancel}
                className="inline-flex min-h-11 items-center rounded-[var(--radius-sm)] border border-[var(--card-line)] px-3 font-medium text-[var(--card-muted)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={question.trim().length === 0}
                className="inline-flex min-h-11 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 font-medium text-[var(--accent-ink)] transition-opacity duration-[140ms] ease-[var(--ease)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2 disabled:opacity-50"
              >
                Send
              </button>
            )}
          </div>
          <p className="mt-1 text-right text-[var(--card-muted)] text-xs tabular-nums">
            {question.length}/{MAX_QUESTION_LENGTH}
          </p>
          <p aria-live="polite" className="sr-only">
            {streaming ? 'Answering your question.' : entries.length > 0 ? 'Answers finished.' : ''}
          </p>
        </form>
      </aside>
    </div>,
    document.body,
  );
}
