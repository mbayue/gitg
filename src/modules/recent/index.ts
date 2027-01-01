/**
 * The recent list's public surface: the hook that reads it and the pure
 * formatting rules it is built on.
 */
export { formatRelativeTime, RECENT_PAGE_SIZE, type RecentRow, toRecentRows } from './lib/format';
export { type Recent, useRecent } from './lib/use-recent';
