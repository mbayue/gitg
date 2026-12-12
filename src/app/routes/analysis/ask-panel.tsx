import { Renderer } from '@openuidev/react-lang';
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { AnalysisView } from '@/api/contracts';
import { AnswerFactsProvider, answerLibrary } from '@/modules/answer';
import { ApiError, askAnalysis, problemKind } from '@/modules/api';

/**
 * Ask gitg: a bar under the summary's stats that opens the Ask column beside
 * the card on a tall desktop window, and a full-height sheet on a phone. Every
 * question is independent, streams its own `Answer`, and stays in this visit's
 * feed; nothing is stored and nothing is sent until a person asks.
 */

const MAX_QUESTION_LENGTH = 300;

/**
 * Four starters exercise the richer components (chart, shared ranking, groups,
 * table) and one keeps the plain count. Every one is answerable from the stored
 * `Analysis`, so the empty state demo shows what Ask can do instead of four
 * numbers.
 */
export const STARTER_QUESTIONS = [
  'How are dependencies split by ecosystem?',
  'Which dependencies are shared by the most packages?',
  'What went wrong during parsing?',
  'Which packages exist?',
  'How many files were indexed?',
] as const;

type EntryStatus = 'streaming' | 'done' | 'error' | 'cancelled';

interface AnswerEntry {
  readonly id: number;
  readonly question: string;
  readonly program: string;
  readonly status: EntryStatus;
  readonly error?: string;
}

type GlobalNoticeKind = 'rate-limit' | 'unavailable';

interface GlobalNotice {
  readonly kind: GlobalNoticeKind;
  readonly message: string;
}

/**
 * Answers that failed for the caller rather than for the question: a spent
 * quota or an unconfigured server is not one broken answer, so it becomes a
 * panel notice and the starter questions stay available (cache hits still work).
 */
function globalNotice(error: ApiError): GlobalNotice | null {
  const kind = problemKind(error.code, error.status);
  if (kind === 'rate-limit') {
    return { kind, message: rateLimitedMessage(error.retryAfterSeconds) };
  }
  if (kind === 'ask-unavailable') {
    return {
      kind: 'unavailable',
      message:
        'Ask is not available on this server right now. The rest of the summary still works.',
    };
  }
  return null;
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

function entryFailureMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return 'Ask could not finish that answer. Try the question again.';
}

/** The bar under the summary's stats. Controlled by the summary, which owns placement. */
export function AskBar({
  buttonRef,
  expanded,
  onToggle,
}: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls="ask-panel"
      className="mb-5 flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-4 text-left transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--accent-soft)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
    >
      <span className="font-semibold text-[var(--card-ink)]">Ask gitg</span>
      <span className="text-[var(--card-muted)] text-sm">
        Ask about counts, packages or diagnostics
      </span>
      <span aria-hidden="true" className="ml-auto text-[var(--card-muted)] text-sm">
        {expanded ? 'Close' : 'Open'}
      </span>
    </button>
  );
}

/**
 * One Ask session. `modal` is the phone sheet: it owns the viewport, traps
 * focus and blocks the page behind it. Without it the panel docks beside the
 * summary card as a non-modal dialog, so both can be read at once.
 */
export function AskPanel({
  view,
  modal,
  onClose,
}: {
  readonly view: AnalysisView;
  readonly modal: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const [question, setQuestion] = useState('');
  const [entries, setEntries] = useState<readonly AnswerEntry[]>([]);
  const [notice, setNotice] = useState<GlobalNotice | null>(null);
  const [live, setLive] = useState('');
  const controllersRef = useRef(new Map<number, AbortController>());
  const nextId = useRef(1);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);

  const run = useCallback(
    async (raw: string, replaceId?: number): Promise<void> => {
      const trimmed = raw.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_LENGTH) return;

      const id = replaceId ?? nextId.current++;
      controllersRef.current.get(id)?.abort();
      const controller = new AbortController();
      controllersRef.current.set(id, controller);

      setNotice(null);
      setEntries((current) => {
        const entry: AnswerEntry = {
          id,
          question: trimmed,
          program: '',
          status: 'streaming',
        };
        if (replaceId === undefined) return [...current, entry];
        return current.map((existing) => (existing.id === id ? entry : existing));
      });

      const update = (patch: Partial<AnswerEntry>): void => {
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
        update({ program, status: 'done' });
        setLive(`Answer ready for “${trimmed}”.`);
      } catch (error) {
        if (controller.signal.aborted) {
          update({ status: 'cancelled' });
          setLive(`Answer stopped for “${trimmed}”.`);
        } else {
          const failure = error instanceof ApiError ? globalNotice(error) : null;
          if (failure !== null) {
            // Not this answer's fault: drop the entry, keep the starters.
            setEntries((current) => current.filter((entry) => entry.id !== id));
            setNotice(failure);
            setLive(failure.message);
          } else {
            update({ status: 'error', error: entryFailureMessage(error) });
          }
        }
      } finally {
        if (controllersRef.current.get(id) === controller) controllersRef.current.delete(id);
      }
    },
    [view.id],
  );

  const stop = useCallback((id: number) => {
    controllersRef.current.get(id)?.abort();
  }, []);

  // A closing panel must not leave provider requests running.
  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  // The dialog owns focus on open; `autoFocus` is not safe inside a portal.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The sheet owns the phone viewport: no scrolling the page behind it and no
  // tabbing out of it. The docked desktop column is non-modal and allows both.
  useEffect(() => {
    if (!modal) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (panel === null) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const first = focusable.item(0);
      const last = focusable.item(focusable.length - 1);
      if (first === null || last === null) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [modal]);

  // A newly asked question brings its thinking state into view.
  useEffect(() => {
    if (entries.length === 0) return;
    const feed = feedRef.current;
    if (feed !== null) feed.scrollTop = feed.scrollHeight;
  }, [entries.length]);

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (question.trim().length === 0) {
      setLive('Type a question first.');
      return;
    }
    const asked = question;
    setQuestion('');
    void run(asked);
  }

  const showStarters = entries.length === 0 || notice !== null;
  const canSend = question.trim().length > 0;

  if (typeof document === 'undefined') return null;

  const panel = (
    <aside
      id="ask-panel"
      ref={panelRef}
      role="dialog"
      aria-modal={modal ? true : undefined}
      aria-labelledby="ask-title"
      aria-describedby="ask-privacy"
      className={
        modal
          ? 'relative flex h-dvh w-full min-w-0 flex-col overflow-hidden rounded-t-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card-solid)] text-[var(--card-ink)] shadow-[var(--shadow)] motion-safe:animate-in motion-safe:slide-in-from-bottom-4 motion-safe:duration-200'
          : 'relative flex min-h-0 w-[27rem] shrink-0 flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card-solid)] text-[var(--card-ink)] shadow-[var(--shadow)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150'
      }
    >
      <header className="flex items-start justify-between gap-3 border-[var(--card-line)] border-b px-4 py-3">
        <div>
          <h2 id="ask-title" className="font-semibold text-[1.125rem] tracking-[-0.01em]">
            Ask gitg
          </h2>
          <p id="ask-privacy" className="text-[var(--card-muted)] text-sm">
            Answers read from this analysis. Your question and a short summary go to an AI provider.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-[var(--card-line)] px-3 text-[var(--card-muted)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
        >
          Close<span className="sr-only"> Ask</span>
        </button>
      </header>

      <div
        ref={feedRef}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain overflow-x-hidden px-4 py-4 [scrollbar-width:thin] [scrollbar-color:var(--scroll-thumb)_transparent]"
      >
        {notice !== null ? (
          <div
            role={notice.kind === 'rate-limit' ? 'alert' : 'status'}
            className="rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3 py-2"
          >
            <p className="text-[var(--warn)] text-sm">{notice.message}</p>
          </div>
        ) : null}

        {showStarters ? (
          <div>
            <p className="mb-3 text-[var(--card-muted)] text-sm">
              Start with a question, or tap one:
            </p>
            <ul className="flex flex-wrap gap-2">
              {STARTER_QUESTIONS.map((starter) => (
                <li key={starter}>
                  <button
                    type="button"
                    onClick={() => void run(starter)}
                    className="inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-left text-[var(--card-ink)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
                  >
                    {starter}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {entries.map((entry) => {
          const streaming = entry.status === 'streaming';
          return (
            <article
              key={entry.id}
              className="flex flex-col gap-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium text-[var(--card-muted)] text-sm [overflow-wrap:anywhere]">
                  {entry.question}
                </p>
                {streaming ? (
                  <button
                    type="button"
                    onClick={() => stop(entry.id)}
                    aria-label={`Stop answering “${entry.question}”`}
                    className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-[var(--card-line)] px-3 text-[var(--card-muted)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
                  >
                    Stop
                  </button>
                ) : null}
              </div>
              {streaming && entry.program.length === 0 ? (
                <p role="status" className="text-[var(--card-muted)] text-sm">
                  Thinking…
                </p>
              ) : null}
              {entry.program.length > 0 ? (
                <AnswerFactsProvider view={view} ask={(next) => void run(next)}>
                  <Renderer
                    response={entry.program}
                    library={answerLibrary}
                    isStreaming={streaming}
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
                    onClick={() => void run(entry.question, entry.id)}
                    className="mt-1 inline-flex min-h-11 items-center font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
                  >
                    Try again
                  </button>
                </div>
              ) : null}
              {entry.status === 'cancelled' ? (
                <div className="flex items-center gap-3">
                  <p className="text-[var(--card-muted)] text-sm">Answer stopped.</p>
                  <button
                    type="button"
                    onClick={() => void run(entry.question, entry.id)}
                    className="inline-flex min-h-11 items-center font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
                  >
                    Ask again
                  </button>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      <form
        onSubmit={onSubmit}
        className="border-[var(--card-line)] border-t px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <label htmlFor="ask-question" className="sr-only">
          Your question
        </label>
        <div className="flex items-end gap-2">
          <div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-3 focus-within:outline-2 focus-within:outline-[var(--accent)] focus-within:outline-offset-2">
            <input
              id="ask-question"
              name="question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              maxLength={MAX_QUESTION_LENGTH}
              ref={inputRef}
              placeholder="Ask about this analysis…"
              autoComplete="off"
              aria-describedby="ask-count"
              className="h-9 w-full bg-transparent text-[var(--card-ink)] text-body outline-none placeholder:text-[var(--card-muted)]"
            />
          </div>
          <button
            type="submit"
            disabled={!canSend}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 font-medium text-[var(--accent-ink)] transition-opacity duration-[140ms] ease-[var(--ease)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2 disabled:opacity-50"
          >
            Send
          </button>
        </div>
        <p id="ask-count" className="mt-1 text-right text-[var(--card-muted)] text-xs tabular-nums">
          {question.length}/{MAX_QUESTION_LENGTH}
        </p>
        <p id="ask-announcer" aria-live="polite" aria-atomic="true" className="sr-only">
          {live}
        </p>
      </form>
    </aside>
  );

  if (!modal) return panel;

  return createPortal(
    <div className="fixed inset-0 z-40 flex items-end justify-center">
      <button
        type="button"
        aria-label="Close Ask"
        onClick={onClose}
        className="absolute inset-0 bg-[rgba(8,20,30,0.28)]"
      />
      {panel}
    </div>,
    document.body,
  );
}
