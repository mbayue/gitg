/**
 * The recent list's public surface: the entry-screen section and the pure
 * formatting rules it is built on. The entry screen renders {@link RecentList}
 * through `src/app/routes/recent-slot.tsx` and nothing else imports `lib/`.
 */
export { formatRelativeTime, RECENT_PAGE_SIZE, type RecentRow, toRecentRows } from './lib/format';
export { RecentList } from './lib/recent-list';
export { type Recent, useRecent } from './lib/use-recent';
