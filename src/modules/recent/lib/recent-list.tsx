import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Card } from '@/app/screen';
import { Button } from '@/components/ui/button';
import { listRepositories } from '@/modules/api';
import { RECENT_PAGE_SIZE, type RecentRow, toRecentRows } from './format';

/** The current time, refreshed once a minute, for relative "time ago" labels. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The entry screen's recent list: the first page of public repositories with a
 * completed analysis, newest first, with "Show more" following the server's
 * opaque cursor. A row is a real link to the repository's latest completed
 * analysis, so selecting one opens the saved result and never starts work.
 */
export function RecentList(): ReactNode {
  const query = useInfiniteQuery({
    queryKey: ['recent-repositories'],
    queryFn: ({ pageParam, signal }) =>
      listRepositories({
        limit: RECENT_PAGE_SIZE,
        signal,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.meta.nextCursor ?? undefined,
    // A failed read is recoverable by hand, so the error state is immediate and
    // "Try again" is the only retry: no silent second request.
    retry: false,
    staleTime: 30_000,
  });

  const pages = query.data?.pages;
  // "5 min ago" keeps moving while the page stays open.
  const now = useMinuteClock();
  const rows = useMemo(() => (pages === undefined ? [] : toRecentRows(pages, now)), [pages, now]);

  return (
    <section aria-labelledby="recent-heading" className="mt-7 text-left">
      <Card padded={false}>
        <h2
          id="recent-heading"
          className="mb-1.5 px-1 font-medium text-[var(--card-muted)] text-[length:var(--text-sm)]"
        >
          Recently analyzed
        </h2>
        {query.isPending ? (
          <RecentPlaceholder />
        ) : query.isError && pages === undefined ? (
          <div className="pb-3">
            <p role="alert" className="px-1 pb-1 text-[var(--card-ink)]">
              Recent analyses could not be loaded.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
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
            {query.hasNextPage || query.isError ? (
              <div className="border-[var(--card-line)] border-t px-1 py-2">
                {query.isError ? (
                  <p role="alert" className="pb-1 text-[var(--card-ink)]">
                    {query.isFetchNextPageError ? 'Could not load more.' : 'Could not refresh.'}
                  </p>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    void (query.isError && !query.isFetchNextPageError
                      ? query.refetch()
                      : query.fetchNextPage())
                  }
                  disabled={query.isFetchingNextPage || query.isFetching}
                >
                  {query.isFetchingNextPage
                    ? 'Loading more…'
                    : query.isError && !query.isFetchNextPageError
                      ? 'Try again'
                      : 'Show more'}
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
