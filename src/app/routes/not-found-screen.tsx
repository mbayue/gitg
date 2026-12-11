import type { ReactNode } from 'react';
import { Card, Screen } from '@/app/screen';

/** Any address the app does not own renders the entry screen's shape, not a 404 page. */
export function NotFoundScreen(): ReactNode {
  return (
    <Screen width="mid" heading="Page not found">
      <Card>
        <h1 className="mb-2 text-[var(--text-display)] font-semibold">Page not found</h1>
        <p className="mb-5 text-[var(--card-muted)]">
          That address does not match anything in gitg. Start with a repository instead.
        </p>
        <a
          href="/"
          className="inline-flex h-12 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-5 font-semibold text-[var(--accent-ink)]"
        >
          Back to search
        </a>
      </Card>
    </Screen>
  );
}
