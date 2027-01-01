import { describe, expect, it } from 'bun:test';
import type { RepositoryListResponse } from '@/api/contracts';
import { formatRelativeTime, RECENT_PAGE_SIZE, toRecentRows } from '@/modules/recent';

/** Local-time dates keep the calendar-day rules independent of the machine's zone. */
function local(year: number, month: number, day: number, hour = 12, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function iso(at: number): string {
  return new Date(at).toISOString();
}

interface PageItem {
  readonly owner: string;
  readonly name: string;
  readonly id: string;
  readonly sha: string;
  readonly at: number;
  readonly ref?: string;
}

function page(items: readonly PageItem[], nextCursor: string | null): RepositoryListResponse {
  return {
    data: items.map((item) => ({
      owner: item.owner,
      name: item.name,
      description: null,
      language: null,
      stars: 0,
      latestAnalysis: {
        id: item.id,
        ref: item.ref ?? 'main',
        commitSha: item.sha,
        completedAt: iso(item.at),
      },
    })),
    meta: { requestId: 'req-1', nextCursor },
  };
}

describe('formatRelativeTime', () => {
  const now = local(2026, 3, 12, 12, 0);

  it('describes a completion within the last minute as just now', () => {
    expect(formatRelativeTime(iso(now - 30_000), now)).toBe('Just now');
  });

  it('counts minutes under an hour', () => {
    expect(formatRelativeTime(iso(now - 12 * 60_000), now)).toBe('12 min ago');
    expect(formatRelativeTime(iso(now - 59 * 60_000), now)).toBe('59 min ago');
  });

  it('counts hours under a day, singular and plural', () => {
    expect(formatRelativeTime(iso(now - 60 * 60_000), now)).toBe('1 hour ago');
    expect(formatRelativeTime(iso(now - 5 * 3_600_000), now)).toBe('5 hours ago');
    expect(formatRelativeTime(iso(now - 23 * 3_600_000), now)).toBe('23 hours ago');
  });

  it('says yesterday for the previous calendar day once a day has passed', () => {
    expect(formatRelativeTime(iso(local(2026, 3, 11, 2, 0)), now)).toBe('Yesterday');
  });

  it('counts days up to a week', () => {
    expect(formatRelativeTime(iso(local(2026, 3, 9, 12, 0)), now)).toBe('3 days ago');
  });

  it('falls back to a short date, adding the year only when it differs', () => {
    expect(formatRelativeTime(iso(local(2026, 3, 2, 12, 0)), now)).toBe('2 Mar');
    expect(formatRelativeTime(iso(local(2025, 11, 20, 12, 0)), now)).toBe('20 Nov 2025');
  });

  it('treats a clock-skewed future timestamp as just now', () => {
    expect(formatRelativeTime(iso(now + 5_000), now)).toBe('Just now');
  });

  it('returns nothing for an unparseable timestamp instead of inventing a time', () => {
    expect(formatRelativeTime('not-a-date', now)).toBe('');
  });
});

describe('toRecentRows', () => {
  const now = local(2026, 3, 12, 12, 0);

  it('flattens pages in order and shortens the commit SHA', () => {
    const rows = toRecentRows(
      [
        page(
          [
            { owner: 'alpha', name: 'one', id: 'a1', sha: 'a'.repeat(40), at: now - 60_000 },
            { owner: 'beta', name: 'two', id: 'b1', sha: 'b'.repeat(40), at: now - 2 * 3_600_000 },
          ],
          'cursor-2',
        ),
        page(
          [{ owner: 'gamma', name: 'three', id: 'c1', sha: 'c'.repeat(40), at: now - 86_400_000 }],
          null,
        ),
      ],
      now,
    );

    expect(rows).toEqual([
      {
        analysisId: 'a1',
        fullName: 'alpha/one',
        ref: 'main',
        shortSha: 'aaaaaaa',
        isCommit: false,
        time: '1 min ago',
      },
      {
        analysisId: 'b1',
        fullName: 'beta/two',
        ref: 'main',
        shortSha: 'bbbbbbb',
        isCommit: false,
        time: '2 hours ago',
      },
      {
        analysisId: 'c1',
        fullName: 'gamma/three',
        ref: 'main',
        shortSha: 'ccccccc',
        isCommit: false,
        time: 'Yesterday',
      },
    ]);
  });

  it('carries the Revision the analysis was produced at', () => {
    const rows = toRecentRows(
      [
        page(
          [{ owner: 'alpha', name: 'one', id: 'a1', sha: 'a'.repeat(40), at: now, ref: 'v2.1.0' }],
          null,
        ),
      ],
      now,
    );

    expect(rows[0]?.ref).toBe('v2.1.0');
  });

  it('returns no rows for an empty first page', () => {
    expect(toRecentRows([page([], null)], now)).toEqual([]);
  });
});

describe('page size', () => {
  it('requests a compact, even first page well inside the server maximum', () => {
    expect(RECENT_PAGE_SIZE).toBeGreaterThan(0);
    expect(RECENT_PAGE_SIZE).toBeLessThanOrEqual(20);
    expect(RECENT_PAGE_SIZE % 2).toBe(0);
    expect(RECENT_PAGE_SIZE).toBe(6);
  });
});
