import { useNavigate, useSearch } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Card, Screen } from '@/app/screen';
import { Button } from '@/components/ui/button';
import { AnalysisStartUnavailableError, useStartAnalysis } from '@/modules/analysis';
import { useCredentialStore } from '@/modules/credential';
import { RecentSlot } from './recent-slot';

/**
 * The entry screen. It is the working tool, not a landing page: one repository
 * field, the optional branch and token disclosure, example repositories, and a
 * recent-analyses slot that its own slice fills in.
 *
 * This slice lands the frame and the start-action seam. Input parsing and the
 * full form land in the entry slice; the Analyze button here calls the module's
 * start action exactly once per press and reports a calm message when that
 * action is still the not-implemented stub.
 */
export function EntryScreen(): ReactNode {
  const search = useSearch({ from: '/' });
  const navigate = useNavigate();
  const [value, setValue] = useState(search.repo ?? '');
  const [ref, setRef] = useState(search.ref ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const hasToken = useCredentialStore((state) => state.hasToken);
  const startAnalysis = useStartAnalysis();

  const canSubmit = value.trim().length > 0 && !pending;

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    const [owner, repo] = value
      .trim()
      .replace(/^https:\/\/github\.com\//, '')
      .split('/');
    if (owner === undefined || repo === undefined) {
      setMessage('Use owner/repo or a GitHub link.');
      return;
    }

    setPending(true);
    setMessage(null);
    try {
      const outcome = await startAnalysis({
        owner,
        repo: repo.replace(/\.git$/, ''),
        ...(ref.trim().length > 0 ? { ref: ref.trim() } : {}),
      });
      await navigate({
        to: '/analyses/$analysisId',
        params: { analysisId: outcome.analysisId },
      });
    } catch (error) {
      setMessage(
        error instanceof AnalysisStartUnavailableError
          ? 'Starting an analysis is not available in this build yet.'
          : 'That did not work. Try again in a moment.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen heading="Analyze a repository">
      <h1 className="mb-3 text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] font-semibold tracking-[-0.04em] text-[var(--fg)]">
        Map any repository
      </h1>
      <p className="mx-auto mb-7 max-w-[46ch] text-[var(--fg-muted)]">
        Paste a GitHub link to see how its packages and files fit together.
      </p>

      <form onSubmit={onSubmit} noValidate>
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="repository">
              Repository
            </label>
            <input
              id="repository"
              ref={inputRef}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="owner/repo or github.com/owner/repo…"
              autoComplete="off"
              spellCheck={false}
              className="h-[52px] min-w-0 flex-1 rounded-[var(--radius-sm)] bg-transparent px-3.5 text-[1.0625rem] text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
            />
            <Button type="submit" size="lg" disabled={!canSubmit} className="h-12 flex-none px-5">
              {pending ? 'Checking…' : 'Analyze'}
            </Button>
          </div>
          <p
            role="alert"
            className="min-h-5 px-3.5 pb-1.5 text-[var(--danger)] text-[var(--text-sm)]"
          >
            {message}
          </p>

          <details className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center px-3.5 text-[var(--card-muted)] text-[var(--text-sm)] hover:text-[var(--card-ink)]">
              Branch or private access
            </summary>
            <div className="grid gap-2 px-1 pt-0 pb-2 sm:grid-cols-2">
              <label className="sr-only" htmlFor="revision">
                Branch, tag or commit
              </label>
              <input
                id="revision"
                value={ref}
                onChange={(event) => setRef(event.target.value)}
                placeholder="Branch, tag or commit (optional)…"
                className="h-11 rounded-[var(--radius-sm)] bg-[var(--field)] px-3.5 text-[var(--text-body)] text-[var(--card-ink)]"
              />
              <label className="sr-only" htmlFor="token">
                GitHub token
              </label>
              <input
                id="token"
                type="password"
                onChange={(event) => useCredentialStore.getState().setToken(event.target.value)}
                placeholder="GitHub token, private repos only…"
                autoComplete="off"
                className="h-11 rounded-[var(--radius-sm)] bg-[var(--field)] px-3.5 text-[var(--text-body)] text-[var(--card-ink)]"
              />
            </div>
            <p className="px-3.5 pb-2.5 text-[var(--card-muted)] text-[var(--text-sm)]">
              The token stays in this tab's memory and is sent only as a request header. Refreshing
              clears it.{hasToken ? ' A token is set.' : ''}
            </p>
          </details>
        </Card>
      </form>
      <RecentSlot />
    </Screen>
  );
}
