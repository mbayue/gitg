import { Link } from '@tanstack/react-router';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen, useFitLayout } from '@/app/screen';
import { useCredentialStore } from '@/modules/credential';
import {
  CountUp,
  MotionEntrance,
  MotionReveal,
  MotionTableBody,
  MotionTableRow,
} from '@/modules/motion';
import { SKY_LIFT_COMPLETE, useSkyLift } from '@/modules/sky';
import {
  formatCompletedAt,
  type SummaryDiagnosticRow,
  type SummaryPackageRow,
  summaryView,
  wasWatched,
} from '@/modules/summary';
import { AskBar, AskPanel } from './ask-panel';

/**
 * The completed analysis. Everything shown comes from the stored analysis
 * through the summary view model; this file only lays it out.
 *
 * Count-up motion belongs to the motion ticket: the final values are shown
 * immediately here, so nothing depends on animation to be readable.
 */
export function SummaryView({ view }: { readonly view: AnalysisView }): ReactNode {
  useSkyLift(SKY_LIFT_COMPLETE);
  // Ask sends the question and a digest to a provider: never for private data.
  const hasToken = useCredentialStore((state) => state.hasToken);
  // The placement is chosen when Ask opens and then held, so crossing the
  // breakpoint never remounts an open session and loses its feed.
  const fits = useFitLayout();
  const [askPlacement, setAskPlacement] = useState<'closed' | 'inline' | 'sheet'>('closed');
  const askBarRef = useRef<HTMLButtonElement | null>(null);
  const closeAsk = useCallback(() => {
    setAskPlacement('closed');
    askBarRef.current?.focus();
  }, []);
  const toggleAsk = useCallback(() => {
    if (askPlacement !== 'closed') {
      closeAsk();
      return;
    }
    setAskPlacement(fits ? 'inline' : 'sheet');
  }, [askPlacement, fits, closeAsk]);
  // Only the progress screen counts as watching: a result that finished after
  // this page opened but was reopened from the recent list was not watched.
  const pageLoadedAt = useRef(
    typeof performance === 'undefined' ? Date.now() : performance.timeOrigin,
  ).current;
  const model = summaryView(view, { pageLoadedAt, watched: wasWatched(view.id) });
  const completed = formatCompletedAt(model.completedAt);

  return (
    <Screen width="wide" heading="Analysis summary" fit>
      <MotionEntrance
        className="text-left fit:flex fit:min-h-0 fit:flex-1 fit:flex-col"
        stagger={0.07}
      >
        <MotionReveal>
          <Link
            to="/"
            className="mb-4 inline-flex h-9 items-center rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-3.5 text-[var(--fg)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            <span aria-hidden="true">←</span>&nbsp;New analysis
          </Link>
        </MotionReveal>

        <MotionReveal className="fit:flex fit:min-h-0 fit:flex-1 fit:flex-col">
          <div className="fit:flex fit:min-h-0 fit:flex-1 fit:flex-row fit:items-stretch fit:gap-6">
            <Card className="fit:flex fit:min-h-0 fit:min-w-0 fit:flex-1 fit:flex-col">
              <h1 className="mb-1 text-display font-semibold tracking-[-0.02em] text-[var(--card-ink)] [overflow-wrap:anywhere]">
                {model.repository}
              </h1>

              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[var(--card-muted)] text-sm">
                <span className="[overflow-wrap:anywhere]">
                  {model.revision} @ {model.shortSha}
                </span>
                {completed !== null && <span>Completed {completed}</span>}
                <CopyLink />
              </div>

              {model.alreadySaved && (
                <div className="mb-4 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-3.5 py-3 text-[var(--card-ink)]">
                  This commit was already analyzed, so the saved result opened right away.
                </div>
              )}

              {model.truncated && (
                <div className="mb-4 rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3.5 py-3 text-[var(--warn)]">
                  This repository is large, so some analysis limits were reached and these counts
                  may be incomplete.
                </div>
              )}

              <dl className="mb-5 grid grid-cols-2 border-[var(--card-line)] border-y sm:grid-cols-4">
                <Stat label="Files indexed" value={model.counts.files} />
                <Stat label="Packages" value={model.counts.packages} />
                <Stat label="Package dependencies" value={model.counts.dependencies} />
                <Stat label="Diagnostics" value={model.counts.diagnostics} />
              </dl>

              {hasToken ? (
                <p className="mb-5 text-[var(--card-muted)] text-sm">
                  Ask gitg is public-only, so it is hidden while a GitHub token is in use.
                </p>
              ) : (
                <AskBar
                  buttonRef={askBarRef}
                  expanded={askPlacement !== 'closed'}
                  onToggle={toggleAsk}
                />
              )}

              <div className="grid gap-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:gap-10 fit:min-h-0 fit:grid-rows-[minmax(0,1fr)]">
                <PackagesTable rows={model.packages} condensed={askPlacement === 'inline'} />
                <DiagnosticsList rows={model.diagnostics} />
              </div>
            </Card>
            {askPlacement === 'inline' ? (
              <AskPanel view={view} modal={false} onClose={closeAsk} />
            ) : null}
          </div>
        </MotionReveal>
      </MotionEntrance>
      {askPlacement === 'sheet' ? <AskPanel view={view} modal onClose={closeAsk} /> : null}
    </Screen>
  );
}

function CopyLink(): ReactNode {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 1_500);
    return () => clearTimeout(timer);
  }, [state]);

  async function onCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void onCopy()}
        className="-mx-1 inline-flex min-h-9 items-center px-1 font-medium text-[var(--accent)] transition-[color] duration-[140ms] ease-[var(--ease)] hover:text-[var(--card-ink)]"
      >
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Copy unavailable' : 'Copy link'}
      </button>
      {/* Outside the button, so it never becomes part of the button's name. */}
      <span aria-live="polite" className="sr-only">
        {state === 'copied'
          ? 'Link copied to the clipboard'
          : state === 'failed'
            ? 'Copying is unavailable in this browser'
            : ''}
      </span>
    </>
  );
}

function Stat({
  label,
  value,
}: {
  readonly label: string;
  /** `null` renders a dash: a value the stored analysis does not carry is never shown as 0. */
  readonly value: number | null;
}): ReactNode {
  return (
    <div className="py-4 pr-4">
      <dt className="text-[var(--card-muted)] text-sm">{label}</dt>
      <dd className="text-display font-semibold leading-tight tracking-[-0.02em]">
        {value === null ? (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">Not recorded</span>
          </>
        ) : (
          <CountUp value={value} />
        )}
      </dd>
    </div>
  );
}

/** Above this many rows the entrance is skipped: each animated row costs a listener. */
const MAX_ANIMATED_ROWS = 50;

function PlainBody({ children }: { readonly children: ReactNode }): ReactNode {
  return <tbody>{children}</tbody>;
}

function PlainRow({ children }: { readonly children: ReactNode }): ReactNode {
  return <tr>{children}</tr>;
}

function PackagesTable({
  rows,
  condensed = false,
}: {
  readonly rows: readonly SummaryPackageRow[];
  /**
   * The Ask column is docked beside the card, so the table has about a third
   * less width. Drop the Path column there instead of letting paths break
   * mid-word; a phone already repeats the path under the name.
   */
  readonly condensed?: boolean;
}): ReactNode {
  const animated = rows.length <= MAX_ANIMATED_ROWS;
  const Body = animated ? MotionTableBody : PlainBody;
  const Row = animated ? MotionTableRow : PlainRow;
  const pathCell = condensed ? 'hidden' : 'hidden sm:table-cell';
  return (
    <section className="fit:flex fit:min-h-0 fit:flex-col">
      <h2 className="mb-1 font-semibold text-[1.375rem] tracking-[-0.02em]">Packages</h2>
      <p className="mb-3 text-[var(--card-muted)] text-sm">
        Workspace packages found in the repository and which ecosystem each belongs to and how many
        dependencies each declares.
      </p>
      {rows.length === 0 ? (
        <p className="text-[var(--card-muted)] text-sm">
          No workspace packages were found. The repository is a single project or has no manifests.
        </p>
      ) : (
        // On a tall desktop window the table scrolls inside the card, under a
        // header that stays in place, so the page itself never scrolls.
        <section
          aria-label={`${rows.length.toLocaleString()} packages`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
          tabIndex={0}
          className="overflow-x-auto fit:min-h-0 fit:overflow-y-auto fit:overscroll-contain fit:[scrollbar-gutter:stable] [scrollbar-width:thin] [scrollbar-color:var(--scroll-thumb)_transparent]"
        >
          <table className="w-full border-collapse text-left">
            <thead className="fit:sticky fit:top-0 fit:z-10 fit:bg-[var(--card-solid)]">
              <tr className="text-[var(--card-muted)] text-sm">
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 pr-3 font-medium"
                >
                  Name
                </th>
                <th
                  scope="col"
                  className={`${pathCell} border-[var(--card-line)] border-b py-2.5 pr-3 font-medium`}
                >
                  Path
                </th>
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 pr-3 font-medium"
                >
                  Ecosystem
                </th>
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 text-right font-medium fit:pr-3"
                >
                  Deps
                </th>
              </tr>
            </thead>
            <Body>
              {rows.map((row) => (
                <Row key={`${row.path}\u0000${row.name}`}>
                  <td className="border-[var(--card-line)] border-b py-2.5 pr-3 font-semibold [overflow-wrap:anywhere]">
                    <span>{row.name}</span>
                    <span className="mt-0.5 block font-normal text-[var(--card-muted)] text-sm sm:hidden">
                      {row.path}
                    </span>
                  </td>
                  <td
                    className={`${pathCell} border-[var(--card-line)] border-b py-2.5 pr-3 text-[var(--card-muted)] [overflow-wrap:anywhere]`}
                  >
                    {row.path}
                  </td>
                  <td className="border-[var(--card-line)] border-b py-2.5 pr-3 text-[var(--card-muted)]">
                    {row.ecosystem}
                  </td>
                  <td className="border-[var(--card-line)] border-b py-2.5 text-right tabular-nums fit:pr-3">
                    {row.dependencies.toLocaleString()}
                  </td>
                </Row>
              ))}
            </Body>
          </table>
        </section>
      )}
    </section>
  );
}

function DiagnosticsList({ rows }: { readonly rows: readonly SummaryDiagnosticRow[] }): ReactNode {
  return (
    <section className="fit:flex fit:min-h-0 fit:flex-col">
      <h2 className="mb-1 font-semibold text-[1.375rem] tracking-[-0.02em]">Diagnostics</h2>
      <p className="mb-3 text-[var(--card-muted)] text-sm">
        Issues found while analyzing this repository. Some results may be incomplete. The result is
        still usable.
      </p>
      {rows.length === 0 ? (
        <p className="text-[var(--card-muted)] text-sm">No analysis issues were reported.</p>
      ) : (
        // A large repository can report hundreds of diagnostics. They scroll
        // inside a keyboard-focusable region: bounded on phones, and filling
        // the card on a tall desktop window, so the page never grows tens of
        // thousands of pixels tall (that flashed blank on fast scrolling).
        <ul
          aria-label={`${rows.length.toLocaleString()} diagnostics`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
          tabIndex={0}
          className="max-h-[32rem] overflow-y-auto overscroll-contain border-[var(--card-line)] border-y fit:max-h-none fit:min-h-0 fit:[scrollbar-gutter:stable] [scrollbar-width:thin] [scrollbar-color:var(--scroll-thumb)_transparent]"
        >
          {rows.map((row) => (
            <li
              key={`${row.code}\u0000${row.path ?? ''}\u0000${row.message}`}
              className="border-[var(--card-line)] border-b py-3 fit:pr-3"
            >
              <p className="font-semibold [overflow-wrap:anywhere]">{row.code}</p>
              <p className="text-[var(--card-muted)] text-sm [overflow-wrap:anywhere]">
                {row.path ?? 'Whole repository'}
              </p>
              <p className="text-sm [overflow-wrap:anywhere]">{row.message}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
