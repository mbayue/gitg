import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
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

/** The list of recent analyses, whatever it looks like. */
export interface Recent {
  readonly rows: readonly RecentRow[];
  readonly state: 'loading' | 'failed' | 'ready';
  /** What could not be read while older rows are still there. */
  readonly problem: string | null;
  readonly isBusy: boolean;
  readonly isLoadingMore: boolean;
  /** Reads more, or again after a failure; `null` when this is everything. */
  readonly more: { readonly label: string; readonly run: () => void } | null;
  readonly retry: () => void;
}

export function useRecent(): Recent {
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

  const isRefreshFailed = query.isError && !query.isFetchNextPageError;
  return {
    rows,
    state: query.isPending ? 'loading' : query.isError && pages === undefined ? 'failed' : 'ready',
    problem: !query.isError
      ? null
      : query.isFetchNextPageError
        ? 'Could not load more.'
        : 'Could not refresh.',
    isBusy: query.isFetching,
    isLoadingMore: query.isFetchingNextPage,
    more:
      query.hasNextPage || query.isError
        ? {
            label: query.isFetchingNextPage
              ? 'Loading more…'
              : isRefreshFailed
                ? 'Try again'
                : 'Show more',
            run: () => void (isRefreshFailed ? query.refetch() : query.fetchNextPage()),
          }
        : null,
    retry: () => void query.refetch(),
  };
}
