import type { ReactNode } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen } from '@/app/screen';
import { PROGRESS_STAGES, progressStageIndex, repositoryLabel, shortSha } from '@/modules/analysis';
import { useAnalysisProgress } from './use-analysis-progress';

/**
 * A queued or running analysis: the repository, its Revision, the six stages,
 * the server's stage and percentage, and the two notes about leaving the page
 * and private access. The stream feeds the query cache; when the stored
 * analysis reaches a terminal status the analysis address swaps this view for
 * the matching one, so this view never decides that an analysis succeeded.
 */
export function ProgressView({ view }: { readonly view: AnalysisView }): ReactNode {
  useAnalysisProgress(view.id);

  const active = progressStageIndex(view.stage);
  const stageLabel = PROGRESS_STAGES[Math.min(active, PROGRESS_STAGES.length - 1)];
  const queued = view.status === 'queued';

  return (
    <Screen width="mid" heading="Analysis progress">
      <Card>
        <h1 className="mb-1 text-[var(--text-display)] font-semibold">{repositoryLabel(view)}</h1>
        <p className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[var(--card-muted)] text-[var(--text-sm)]">
          <span>
            {view.ref} @ {shortSha(view.commitSha)}
          </span>
          <span>{queued ? 'Queued' : 'Analyzing'}</span>
        </p>

        <div
          className="h-1.5 overflow-hidden rounded-full bg-[var(--field)]"
          role="progressbar"
          aria-valuenow={view.progress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Analysis progress"
        >
          <div
            className="h-full bg-[var(--accent)] transition-[width] duration-[240ms] ease-[var(--ease)] motion-reduce:transition-none"
            style={{ width: `${view.progress}%` }}
          />
        </div>
        <p
          className="mt-2 text-[var(--card-muted)] text-[var(--text-sm)]"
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
                      : now
                        ? 'animate-spin border-[var(--accent)] border-t-transparent motion-reduce:animate-none'
                        : 'border-[var(--card-line)]'
                  }`}
                >
                  {done ? '✓' : ''}
                </span>
                <span>{stage}</span>
                <span className="sr-only">{done ? 'Done' : now ? 'In progress' : 'Waiting'}</span>
              </li>
            );
          })}
        </ol>

        <div className="mt-5 grid gap-6 border-t border-[var(--card-line)] pt-4 sm:grid-cols-2">
          <div>
            <h2 className="mb-1 font-semibold text-[var(--text-body)]">You can leave this page</h2>
            <p className="text-[var(--card-muted)] text-[var(--text-sm)]">
              The analysis runs on the server. Come back to this link and it picks up where it left
              off, without starting again.
            </p>
          </div>
          <div>
            <h2 className="mb-1 font-semibold text-[var(--text-body)]">Private repositories</h2>
            <p className="text-[var(--card-muted)] text-[var(--text-sm)]">
              Your token is only held in this tab. If you refresh, enter it again to reopen a
              private result.
            </p>
          </div>
        </div>
      </Card>
    </Screen>
  );
}
