import type { RepositoryListResponse } from '@/api/contracts';
import { isOpenedByCommit } from '@/modules/revision';

/**
 * The recent list's pure half: how many rows the first page asks for, how a
 * completion time reads to a person, and how a list response becomes rows.
 * Kept free of React so the formatting rules are testable on their own.
 */

/**
 * Rows requested per page: 6 gives 3 balanced 2-column rows on desktop, stays
 * compact on mobile, and sits well inside the server's maximum of 100.
 */
export const RECENT_PAGE_SIZE = 6;

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * A short, honest description of how long ago `iso` was, as seen from `now`:
 * `Just now`, `12 min ago`, `5 hours ago`, `Yesterday`, `3 days ago`, then a
 * short date (`2 Mar`, or `20 Nov 2025` across a year boundary). An
 * unparseable timestamp yields an empty string so the caller renders no time
 * rather than inventing one.
 */
export function formatRelativeTime(iso: string, now: number): string {
  const then = new Date(iso);
  const current = new Date(now);
  if (Number.isNaN(then.getTime()) || Number.isNaN(current.getTime())) return '';

  const seconds = Math.max(0, Math.round((current.getTime() - then.getTime()) / 1000));
  if (seconds < 60) return 'Just now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;

  // Calendar days in the viewer's own zone, so "Yesterday" means yesterday.
  const start = Date.UTC(then.getFullYear(), then.getMonth(), then.getDate());
  const end = Date.UTC(current.getFullYear(), current.getMonth(), current.getDate());
  const days = Math.round((end - start) / 86_400_000);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;

  const date = `${then.getDate()} ${MONTHS[then.getMonth()] ?? ''}`;
  return then.getFullYear() === current.getFullYear() ? date : `${date} ${then.getFullYear()}`;
}

/** One row of the recent list, ready to render and to navigate from. */
export interface RecentRow {
  /** The repository's latest completed analysis: where the row opens. */
  readonly analysisId: string;
  readonly fullName: string;
  /** The Revision the analysis was produced at (branch, tag or commit). */
  readonly ref: string;
  /** Short commit SHA of that analysis; never invented, only shortened. */
  readonly shortSha: string;
  /** Whether it was opened by that commit, so that `ref` says nothing more. */
  readonly isCommit: boolean;
  /** Relative completion time, or `''` when the timestamp was unusable. */
  readonly time: string;
}

/** Flattens the cursor pages into rows, newest first as the server ordered them. */
export function toRecentRows(pages: readonly RepositoryListResponse[], now: number): RecentRow[] {
  return pages.flatMap((page) =>
    page.data.map((item) => ({
      analysisId: item.latestAnalysis.id,
      fullName: `${item.owner}/${item.name}`,
      ref: item.latestAnalysis.ref,
      shortSha: item.latestAnalysis.commitSha.slice(0, 7),
      isCommit: isOpenedByCommit(item.latestAnalysis),
      time: formatRelativeTime(item.latestAnalysis.completedAt, now),
    })),
  );
}
