import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Card, Screen } from '@/app/screen';
import { useDocumentSeo } from '@/app/use-document-seo';
import { Button } from '@/components/ui/button';
import { ApiError, problemKind } from '@/modules/api';
import { useCredentialStore } from '@/modules/credential';
import { MotionEntrance, MotionReveal } from '@/modules/motion';
import { DEFAULT_SKY_LIFT, useSkyLift } from '@/modules/sky';

/**
 * The neutral stop for an unknown, expired or inaccessible analysis. The same
 * page is shown for all three, so nothing leaks about whether a private result
 * exists, and it never names the repository.
 *
 * A refresh clears the in-memory token, so a private result asks for it again
 * here: entering it moves the credential epoch, which re-reads this address.
 */
export function UnavailableView({
  error,
  repository = false,
}: {
  readonly error: unknown;
  readonly repository?: boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const setToken = useCredentialStore((state) => state.setToken);
  useDocumentSeo({
    title: 'Unavailable — gitg',
    robots: 'noindex, nofollow',
    canonicalPath: '/',
  });
  useSkyLift(DEFAULT_SKY_LIFT);
  const [value, setValue] = useState('');
  const ambiguous =
    repository &&
    error instanceof ApiError &&
    problemKind(error.code, error.status) === 'commit-prefix-ambiguous';
  const unavailable =
    error instanceof ApiError &&
    (error.status === 404 || (repository && [401, 403].includes(error.status)));
  const heading = unavailable
    ? repository
      ? 'Repository unavailable'
      : 'Analysis unavailable'
    : repository
      ? 'Could not load this repository'
      : 'Could not load this analysis';

  async function applyToken(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const token = value.trim();
    if (token.length === 0) return;
    setValue('');
    setToken(token);
    await queryClient.invalidateQueries({ queryKey: [repository ? 'repository' : 'analysis'] });
  }

  const [retrying, setRetrying] = useState(false);

  async function tryAgain(): Promise<void> {
    setRetrying(true);
    try {
      await queryClient.invalidateQueries({ queryKey: [repository ? 'repository' : 'analysis'] });
    } finally {
      setRetrying(false);
    }
  }

  return (
    <Screen width="mid" heading={heading}>
      <MotionEntrance stagger={0.06}>
        <MotionReveal>
          <Card>
            <h1 className="mb-2 text-balance text-display font-semibold">{heading}</h1>
            <p className="mb-5 text-[var(--card-muted)]">
              {repository && unavailable
                ? 'Check the owner and repository name, or enter a GitHub token with access to this repository.'
                : ambiguous
                  ? error.message
                  : unavailable
                    ? 'It may have expired, or it belongs to a private repository. Private results disappear one hour after they finish, and a refresh clears your token. Enter the repository again to start a new analysis.'
                    : error instanceof ApiError
                      ? error.message
                      : 'Try again in a moment.'}
            </p>

            {unavailable ? (
              <div className="mb-5 rounded-[var(--radius-sm)] bg-[var(--field)] p-3.5 text-left">
                <h2 className="mb-1 font-semibold text-body">Have private access?</h2>
                <p className="mb-3 text-[var(--card-muted)] text-sm">
                  {repository
                    ? 'Use the same token to reopen a private result. Refreshing clears the token from this tab.'
                    : "Enter the GitHub token this result was analyzed with. It stays in this tab's memory and a refresh clears it, so you will be asked again."}
                </p>
                <form onSubmit={(event) => void applyToken(event)} className="flex flex-wrap gap-2">
                  <label className="sr-only" htmlFor="unavailable-token">
                    GitHub token
                  </label>
                  <input
                    id="unavailable-token"
                    name="token"
                    type="password"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    placeholder="GitHub token, private repos only…"
                    autoComplete="off"
                    spellCheck={false}
                    className="min-h-11 sm:h-10 sm:min-h-0 min-w-0 flex-1 rounded-[var(--radius-sm)] bg-[var(--card)] px-3 text-[var(--card-ink)] text-sm placeholder:text-[var(--card-muted)]"
                  />
                  <Button
                    type="submit"
                    disabled={value.trim().length === 0}
                    className="min-h-11 sm:h-10 sm:min-h-0 px-4 font-semibold transition-[background-color,opacity] duration-[140ms] ease-[var(--ease)]"
                  >
                    Use token
                  </Button>
                </form>
              </div>
            ) : !ambiguous ? (
              <Button
                type="button"
                onClick={() => void tryAgain()}
                disabled={retrying}
                className="mb-5 h-10 px-4 font-semibold transition-[background-color,opacity] duration-[140ms] ease-[var(--ease)]"
              >
                {retrying ? 'Retrying…' : 'Try again'}
              </Button>
            ) : null}

            <Link
              to="/"
              className="inline-flex h-12 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-5 font-semibold text-[var(--accent-ink)] transition-opacity duration-[140ms] ease-[var(--ease)] hover:opacity-90"
            >
              Back to search
            </Link>
          </Card>
        </MotionReveal>
      </MotionEntrance>
    </Screen>
  );
}
