import type { ReactNode } from 'react';
import { Card, Screen } from '@/app/screen';
import { ApiError } from '@/modules/api';

/** Neutral page for an unknown, expired or inaccessible analysis, or a load failure. */
export function UnavailableView({ error }: { readonly error: unknown }): ReactNode {
  const unavailable = error instanceof ApiError && error.status === 404;
  return (
    <Screen width="mid" heading="Analysis unavailable">
      <Card>
        <h1 className="mb-2 text-[var(--text-display)] font-semibold">
          {unavailable ? 'Analysis unavailable' : 'Could not load this analysis'}
        </h1>
        <p className="mb-5 text-[var(--card-muted)]">
          {unavailable
            ? 'It may have expired, or it belongs to a private repository. Private results disappear one hour after they finish, and a refresh clears your token. Enter the repository again to start a new analysis.'
            : error instanceof ApiError
              ? error.message
              : 'Try again in a moment.'}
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
