import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Card } from '@/app/screen';
import { Button } from '@/components/ui/button';
import type { RecentRow } from './format';
import { useRecent } from './use-recent';

/**
 * The entry screen's recent list: the first page of public repositories with a
 * completed analysis, newest first, with "Show more" following the server's
 * opaque cursor. A row is a real link to the repository's latest completed
 * analysis, so selecting one opens the saved result and never starts work.
 */
export function RecentList(): ReactNode {
  const { rows, state, problem, isBusy, more, retry } = useRecent();
  return (
    <section aria-labelledby="recent-heading" className="mt-7 text-left">
      <Card padded={false}>
        <h2
          id="recent-heading"
          className="mb-1.5 px-1 font-medium text-[var(--card-muted)] text-[length:var(--text-sm)]"
        >
          Recently analyzed
        </h2>
        {state === 'loading' ? (
          <RecentPlaceholder />
        ) : state === 'failed' ? (
          <div className="pb-3">
            <p role="alert" className="px-1 pb-1 text-[var(--card-ink)]">
              Recent analyses could not be loaded.
            </p>
            <Button type="button" variant="outline" onClick={retry} disabled={isBusy}>
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <p className="px-1 pb-3 text-[var(--card-muted)]">
            No public repository has a saved analysis yet. Paste a link above to be the first.
          </p>
        ) : (
          <>
            <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
              {rows.map((row) => (
                <RecentRowLink key={row.analysisId} row={row} />
              ))}
            </ul>
            {more !== null ? (
              <div className="border-[var(--card-line)] border-t px-1 py-2">
                {problem !== null ? (
                  <p role="alert" className="pb-1 text-[var(--card-ink)]">
                    {problem}
                  </p>
                ) : null}
                <Button type="button" variant="ghost" onClick={more.run} disabled={isBusy}>
                  {more.label}
                </Button>
              </div>
            ) : null}
          </>
        )}
        <p className="px-1 pt-2 pb-3 text-[var(--card-muted)] text-[length:var(--text-sm)]">
          Public repositories with a saved result only. This is everyone's recent activity, not your
          history.
        </p>
      </Card>
    </section>
  );
}

/**
 * One row: the repository name, then its Revision, short commit SHA and how
 * long ago it finished. A row is a link to the saved result.
 */
function RecentRowLink({ row }: { readonly row: RecentRow }): ReactNode {
  const [owner = '', repo = ''] = row.fullName.split('/');
  return (
    <li>
      <Link
        to="/$owner/$repo"
        params={{ owner, repo }}
        className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-sm)] border-[var(--card-line)] border-t px-1 transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)]"
      >
        <span translate="no" className="min-w-0 truncate font-medium text-[var(--card-ink)]">
          {row.fullName}
        </span>
        <span className="min-w-0 max-w-[60%] flex-none truncate text-[var(--card-muted)] text-[length:var(--text-sm)] tabular-nums">
          <span translate="no">
            {row.ref} · {row.shortSha}
          </span>
          {row.time.length > 0 ? ` · ${row.time}` : ''}
        </span>
      </Link>
    </li>
  );
}

/** A calm placeholder: no shimmer, so reduced motion has nothing to switch off. */
function RecentPlaceholder(): ReactNode {
  return (
    <div aria-busy="true" className="px-1">
      <p className="sr-only">Loading recent analyses…</p>
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex h-11 items-center border-[var(--card-line)] border-t px-1">
          <div className="h-3 w-2/5 rounded-[var(--radius-sm)] bg-[var(--field)]" />
        </div>
      ))}
    </div>
  );
}
