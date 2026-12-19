import { Link } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen } from '@/app/screen';
import { Button } from '@/components/ui/button';
import {
  PROGRESS_STAGES,
  progressStageIndex,
  progressStageLabel,
  reconnectMessage,
  repositoryLabel,
  shortSha,
} from '@/modules/analysis';
import { useCredentialStore } from '@/modules/credential';
import { MotionEntrance, MotionReveal } from '@/modules/motion';
import { skyLiftForProgress, useSkyLift } from '@/modules/sky';
import { markWatched } from '@/modules/summary';
import { useAnalysisProgress } from './use-analysis-progress';

/**
 * A queued or running analysis: the repository, its Revision, the six stages,
 * the server's stage and percentage, and the two notes about leaving the page
 * and private access. The stream feeds the query cache; when the stored
 * analysis reaches a terminal status the analysis address swaps this view for
 * the matching one, so this view never decides that an analysis succeeded.
 *
 * A dropped connection is named honestly while the transport backs off, and a
 * session that gives up becomes a stable stopped notice with a manual retry.
 */
export function ProgressView({ view }: { readonly view: AnalysisView }): ReactNode {
  const { reconnect, gaveUp, retry } = useAnalysisProgress(view.id);
  useEffect(() => markWatched(view.id), [view.id]);
  // Decoration only: the bar and the stage list stay the real indicators.
  useSkyLift(skyLiftForProgress(view.progress));

  const active = progressStageIndex(view.stage);
  const stageLabel = progressStageLabel(view.stage);
  const queued = view.status === 'queued';

  return (
    <Screen width="mid" heading="Analysis progress">
      <MotionEntrance stagger={0.06}>
        <MotionReveal>
          <Link
            to="/"
            className="mb-4 inline-flex min-h-11 sm:h-9 sm:min-h-0 items-center rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-3.5 text-[var(--fg)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            <span aria-hidden="true">←</span>&nbsp;New analysis
          </Link>
        </MotionReveal>
        <MotionReveal>
          <Card>
            <h1 translate="no" className="mb-1 text-display font-semibold [overflow-wrap:anywhere]">
              {repositoryLabel(view)}
            </h1>
            <p className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[var(--card-muted)] text-sm">
              <span translate="no" className="[overflow-wrap:anywhere]">
                {view.ref} @ {shortSha(view.commitSha)}
              </span>
              <span>{queued ? 'Queued' : gaveUp ? 'Updates stopped' : 'Analyzing'}</span>
            </p>

            {reconnect !== null && (
              <p
                role="status"
                aria-live="polite"
                className="mb-4 rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3.5 py-3 text-[var(--warn)] text-sm"
              >
                {reconnectMessage(reconnect.attempt, reconnect.maxAttempts)}
              </p>
            )}

            {gaveUp && (
              <div
                role="alert"
                className="mb-4 rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3.5 py-3"
              >
                <h2 className="font-semibold text-body text-[var(--warn)]">Live updates stopped</h2>
                <p className="mt-1 text-[var(--warn)] text-sm">
                  The connection closed. The analysis may still be running in the background.
                </p>
                <Button
                  type="button"
                  onClick={retry}
                  className="mt-3 h-10 px-4 font-semibold transition-[background-color,opacity,transform] duration-[140ms] ease-[var(--ease)]"
                >
                  Try again
                </Button>
              </div>
            )}

            <div
              className="h-1.5 overflow-hidden rounded-full bg-[var(--field)]"
              role="progressbar"
              aria-valuenow={view.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Analysis progress"
            >
              <div
                className="h-full w-full origin-left bg-[var(--accent)] transition-transform duration-[240ms] ease-[var(--ease)] motion-reduce:transition-none"
                style={{ transform: `scaleX(${Math.max(0, Math.min(100, view.progress)) / 100})` }}
              />
            </div>
            <p
              className="mt-2 text-[var(--card-muted)] text-sm"
              aria-live="polite"
              aria-atomic="true"
            >
              {stageLabel} · {view.progress}%
            </p>

            <ol className="mt-4">
              {PROGRESS_STAGES.map((stage, index) => {
                const done = index < active;
                const now = index === active;
                return (
                  <li
                    key={stage}
                    className={`flex items-center gap-3 border-t border-[var(--card-line)] py-2.5 transition-[color] duration-[200ms] ease-[var(--ease)] motion-reduce:transition-none ${
                      done || now ? 'text-[var(--card-ink)]' : 'text-[var(--card-muted)]'
                    } ${now ? 'font-semibold' : ''}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`grid size-[18px] flex-none place-items-center rounded-full border-2 text-[11px] ${
                        done
                          ? 'border-[var(--ok)] bg-[var(--ok)] text-[var(--accent-ink)]'
                          : now && !gaveUp
                            ? 'animate-spin border-[var(--accent)] border-t-transparent motion-reduce:animate-none'
                            : now
                              ? 'border-[var(--warn)]'
                              : 'border-[var(--card-line)]'
                      }`}
                    >
                      {done ? '✓' : ''}
                    </span>
                    <span>{stage}</span>
                    <span className="sr-only">
                      {done ? 'Done' : now ? (gaveUp ? 'Paused' : 'In progress') : 'Waiting'}
                    </span>
                  </li>
                );
              })}
            </ol>

            <div className="mt-5 grid gap-6 border-t border-[var(--card-line)] pt-4 sm:grid-cols-2">
              <div>
                <h2 className="mb-1 font-semibold text-body">You can leave this page</h2>
                <p className="text-[var(--card-muted)] text-sm">
                  The analysis runs on the server. Come back to this link and it picks up where it
                  left off, without starting again.
                </p>
              </div>
              <div>
                <h2 className="mb-1 font-semibold text-body">Private repositories</h2>
                <p className="text-[var(--card-muted)] text-sm">
                  Your token is only held in this tab. If you refresh, enter it again to reopen a
                  private result.
                </p>
                <TokenControl />
              </div>
            </div>
          </Card>
        </MotionReveal>
      </MotionEntrance>
    </Screen>
  );
}

/**
 * Changes the in-memory token from a running screen. The credential epoch moves,
 * which aborts this stream and drops every result fetched with the old token,
 * so a late response can never repopulate the view.
 */
function TokenControl(): ReactNode {
  const hasToken = useCredentialStore((state) => state.hasToken);
  const setToken = useCredentialStore((state) => state.setToken);
  const clearToken = useCredentialStore((state) => state.clearToken);
  const [value, setValue] = useState('');

  function applyToken(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const token = value.trim();
    if (token.length === 0) return;
    setToken(token);
    setValue('');
  }

  return (
    <details className="group mt-2">
      <summary className="flex min-h-9 cursor-pointer list-none items-center text-[var(--card-muted)] text-sm transition-colors duration-[140ms] ease-[var(--ease)] hover:text-[var(--card-ink)]">
        Change token
      </summary>
      <form onSubmit={applyToken} className="mt-2 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="progress-token">
          GitHub token
        </label>
        <input
          id="progress-token"
          type="password"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="GitHub token, private repos only…"
          autoComplete="off"
          spellCheck={false}
          className="h-10 min-w-0 flex-1 rounded-[var(--radius-sm)] bg-[var(--field)] px-3 text-[var(--card-ink)] text-sm placeholder:text-[var(--card-muted)]"
        />
        <Button
          type="submit"
          disabled={value.trim().length === 0}
          className="h-10 px-3 font-semibold transition-[background-color,opacity] duration-[140ms] ease-[var(--ease)]"
        >
          Use token
        </Button>
        {hasToken && (
          <Button
            type="button"
            variant="ghost"
            onClick={clearToken}
            className="h-10 px-3 text-sm transition-[background-color,opacity] duration-[140ms] ease-[var(--ease)]"
          >
            Forget token
          </Button>
        )}
      </form>
      <p className="mt-2 text-[var(--card-muted)] text-sm">
        Changing or clearing the token reopens this analysis with the new credential. Nothing
        fetched with the old token stays on screen.
      </p>
    </details>
  );
}
