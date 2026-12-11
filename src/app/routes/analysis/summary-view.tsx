import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen } from '@/app/screen';
import {
  formatCompletedAt,
  type SummaryDiagnosticRow,
  type SummaryPackageRow,
  summaryView,
} from '@/modules/summary';

/**
 * The completed analysis. Everything shown comes from the stored analysis
 * through the summary view model; this file only lays it out.
 *
 * Count-up motion belongs to the motion ticket: the final values are shown
 * immediately here, so nothing depends on animation to be readable.
 */
export function SummaryView({ view }: { readonly view: AnalysisView }): ReactNode {
  // The document's own start time, not this component's mount time: a result
  // watched live finished after the page opened, while a reopened one did not.
  const pageLoadedAt = useRef(
    typeof performance === 'undefined' ? Date.now() : performance.timeOrigin,
  ).current;
  const model = summaryView(view, { pageLoadedAt });
  const completed = formatCompletedAt(model.completedAt);

  return (
    <Screen width="wide" heading="Analysis summary">
      <div className="text-left">
        <a
          href="/"
          className="mb-4 inline-flex h-9 items-center rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-3.5 text-[var(--fg)] text-[var(--text-sm)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
        >
          ← New analysis
        </a>

        <Card>
          <h1 className="mb-1 text-[var(--text-display)] font-semibold tracking-[-0.02em] text-[var(--card-ink)] [overflow-wrap:anywhere]">
            {model.repository}
          </h1>

          <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[var(--card-muted)] text-[var(--text-sm)]">
            <span>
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
              This repository is large, so the snapshot was capped. Only the first{' '}
              {model.counts.files.toLocaleString()} files were indexed, so these counts are
              incomplete.
            </div>
          )}

          <dl className="mb-5 grid grid-cols-2 border-[var(--card-line)] border-y sm:grid-cols-4">
            <Stat label="Files indexed" value={model.counts.files} />
            <Stat label="Packages" value={model.counts.packages} />
            <Stat label="Package dependencies" value={model.counts.dependencies} />
            <Stat label="Diagnostics" value={model.counts.diagnostics} />
          </dl>

          <div className="grid gap-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:gap-10">
            <PackagesTable rows={model.packages} />
            <DiagnosticsList rows={model.diagnostics} />
          </div>
        </Card>
      </div>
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
    <button
      type="button"
      onClick={() => void onCopy()}
      className="font-medium text-[var(--accent)] transition-[color] duration-[140ms] ease-[var(--ease)] hover:text-[var(--card-ink)]"
    >
      {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Copy unavailable' : 'Copy link'}
      <span aria-live="polite" className="sr-only">
        {state === 'copied' ? 'Link copied to the clipboard' : ''}
      </span>
    </button>
  );
}

function Stat({ label, value }: { readonly label: string; readonly value: number }): ReactNode {
  return (
    <div className="py-4 pr-4">
      <dt className="text-[var(--card-muted)] text-[var(--text-sm)]">{label}</dt>
      <dd className="text-[var(--text-display)] font-semibold leading-tight tracking-[-0.02em]">
        {value.toLocaleString()}
      </dd>
    </div>
  );
}

function PackagesTable({ rows }: { readonly rows: readonly SummaryPackageRow[] }): ReactNode {
  return (
    <section>
      <h2 className="mb-1 font-semibold text-[1.375rem] tracking-[-0.02em]">Packages</h2>
      <p className="mb-3 text-[var(--card-muted)] text-[var(--text-sm)]">
        Workspace packages found in the repository and how many dependencies each declares.
      </p>
      {rows.length === 0 ? (
        <p className="text-[var(--card-muted)] text-[var(--text-sm)]">
          No workspace packages were found. The repository is a single project or has no manifests.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--card-muted)] text-[var(--text-sm)]">
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 pr-3 font-medium"
                >
                  Name
                </th>
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 pr-3 font-medium"
                >
                  Path
                </th>
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 pr-3 text-right font-medium"
                >
                  Files
                </th>
                <th
                  scope="col"
                  className="border-[var(--card-line)] border-b py-2.5 text-right font-medium"
                >
                  Deps
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.path}\u0000${row.name}`}>
                  <td className="border-[var(--card-line)] border-b py-2.5 pr-3 font-semibold [overflow-wrap:anywhere]">
                    {row.name}
                  </td>
                  <td className="border-[var(--card-line)] border-b py-2.5 pr-3 text-[var(--card-muted)] [overflow-wrap:anywhere]">
                    {row.path}
                  </td>
                  <td className="border-[var(--card-line)] border-b py-2.5 pr-3 text-right tabular-nums">
                    {row.files === null ? (
                      <span title="Not recorded">
                        —<span className="sr-only"> not recorded</span>
                      </span>
                    ) : (
                      row.files.toLocaleString()
                    )}
                  </td>
                  <td className="border-[var(--card-line)] border-b py-2.5 text-right tabular-nums">
                    {row.dependencies.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DiagnosticsList({ rows }: { readonly rows: readonly SummaryDiagnosticRow[] }): ReactNode {
  return (
    <section>
      <h2 className="mb-1 font-semibold text-[1.375rem] tracking-[-0.02em]">Diagnostics</h2>
      <p className="mb-3 text-[var(--card-muted)] text-[var(--text-sm)]">
        Files the parser could only read in part. The result is still usable.
      </p>
      {rows.length === 0 ? (
        <p className="text-[var(--card-muted)] text-[var(--text-sm)]">
          No parser diagnostics. Every indexed file was read in full.
        </p>
      ) : (
        <ul className="border-[var(--card-line)] border-t">
          {rows.map((row) => (
            <li
              key={`${row.code}\u0000${row.path ?? ''}\u0000${row.message}`}
              className="border-[var(--card-line)] border-b py-3"
            >
              <p className="font-semibold [overflow-wrap:anywhere]">{row.code}</p>
              <p className="text-[var(--card-muted)] text-[var(--text-sm)] [overflow-wrap:anywhere]">
                {row.path ?? 'Whole repository'}
              </p>
              <p className="text-[var(--text-sm)] [overflow-wrap:anywhere]">{row.message}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
