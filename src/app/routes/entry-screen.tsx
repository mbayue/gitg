import { DEFAULT_SEO_TITLE } from '@shared/seo';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Card, Screen } from '@/app/screen';
import { useDocumentSeo } from '@/app/use-document-seo';
import { Button } from '@/components/ui/button';
import {
  type StartFailure,
  type StartRequest,
  startFailure,
  useStartAnalysis,
} from '@/modules/analysis';
import { useCredentialStore } from '@/modules/credential';
import { MotionEntrance, MotionReveal } from '@/modules/motion';
import {
  createSubmitOnce,
  parseRepositoryInput,
  prefillRepository,
  toStartRequest,
} from '@/modules/repository-input';
import { DEFAULT_SKY_LIFT, useSkyLift } from '@/modules/sky';
import { RecentSlot } from './recent-slot';

/**
 * The entry screen: the working tool itself, not a landing page. One repository
 * field with inline validation, the optional branch and token disclosure,
 * example repositories, and the recent-analyses slot below the form.
 *
 * Analyze is enabled only for a valid input and stays disabled while a request
 * is pending; a second press is ignored by the submit guard. Nothing is sent
 * until the person presses Analyze, and a prefilled link only fills the fields.
 */

const EXAMPLES = ['honojs/hono', 'colinhacks/zod', 'elysiajs/elysia'] as const;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/** The entry-line sentence for a start failure, with a live rate-limit countdown. */
function failureMessageFor(failure: StartFailure, retryRemaining: number): string {
  switch (failure.kind) {
    case 'private-access':
    case 'queue-full':
    case 'other':
      return failure.message;
    case 'rate-limit': {
      if (retryRemaining === 0) return 'The wait is over. Try again.';
      const wait = `in ${retryRemaining} ${retryRemaining === 1 ? 'second' : 'seconds'}`;
      return failure.source === 'quota'
        ? `Too many analyses from this network right now. Try again ${wait}.`
        : `GitHub is rate limiting requests. Try again ${wait}.`;
    }
  }
}

export function EntryScreen(): ReactNode {
  useDocumentSeo({
    title: DEFAULT_SEO_TITLE,
    robots: 'index, follow',
    canonicalPath: '/',
  });
  const search = useSearch({ from: '/' });
  const navigate = useNavigate();
  // Search parameters only seed the fields; they never start anything.
  const [value, setValue] = useState(() => prefillRepository(search)?.repository ?? '');
  const [revision, setRevision] = useState(() => prefillRepository(search)?.ref ?? '');
  const [failure, setFailure] = useState<StartFailure | null>(null);
  const [retryUntil, setRetryUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pending, setPending] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const repositoryRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const hasToken = useCredentialStore((state) => state.hasToken);
  const setToken = useCredentialStore((state) => state.setToken);
  const startAnalysis = useStartAnalysis();
  // The entry screen rests the sun or moon at the design reference's middle height.
  useSkyLift(DEFAULT_SKY_LIFT);
  const parsed = parseRepositoryInput(value);
  const error = parsed.kind === 'invalid' ? parsed.message : null;
  const retryRemaining =
    retryUntil === null ? 0 : Math.max(0, Math.ceil((retryUntil - nowMs) / 1000));
  const failureMessage = failure === null ? null : failureMessageFor(failure, retryRemaining);
  // The guard is created once, so it survives re-renders, and always calls the
  // current start action through a ref rather than capturing the first one.
  const startRef = useRef(startAnalysis);
  useEffect(() => {
    startRef.current = startAnalysis;
  }, [startAnalysis]);
  const submitOnce = useMemo(
    () => createSubmitOnce((request: StartRequest) => startRef.current(request)),
    [],
  );
  const canSubmit = parsed.kind === 'valid' && !pending && retryRemaining === 0;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      repositoryRef.current?.focus();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // A rate limit counts down visibly until the server's Retry-After elapses.
  useEffect(() => {
    if (retryUntil === null) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= retryUntil) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [retryUntil]);

  // A missing or private repository opens the disclosure and puts the cursor
  // in the token field, so the next step is obvious without a wall of text.
  useEffect(() => {
    if (failure?.kind !== 'private-access') return;
    setOptionsOpen(true);
    const timer = setTimeout(() => tokenRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [failure]);

  const fillExample = useCallback((example: string) => {
    setValue(example);
    // A branch from an earlier link belongs to that repository, not the example.
    setRevision('');
    // A rate limit is per network, not per repository: keep its countdown.
    setFailure((current) => (current?.kind === 'rate-limit' ? current : null));
    setRetryUntil((until) => (until !== null && until > Date.now() ? until : null));
    repositoryRef.current?.focus();
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (parsed.kind !== 'valid' || pending || retryRemaining > 0) return;

    setFailure(null);
    setRetryUntil(null);
    const input = toStartRequest(parsed, revision);
    const request = submitOnce(input);
    if (request === null) return;

    setPending(true);
    try {
      const outcome = await request;
      await navigate({
        to: '/analyses/$analysisId',
        params: { analysisId: outcome.analysisId },
        state: { afterAnalysis: input.ref ? 'commit' : 'latest' },
      });
    } catch (cause) {
      const problem = startFailure(cause);
      setFailure(problem);
      if (problem.kind === 'rate-limit') {
        const now = Date.now();
        setNowMs(now);
        setRetryUntil(now + problem.retryAfterSeconds * 1000);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen heading="Analyze a repository" align="top">
      <MotionEntrance stagger={0.07}>
        <div className="hero-sky-mist mx-auto mb-7 max-w-[40rem] px-0 py-2 sm:px-3">
          <h1 className="mb-3 text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] font-semibold tracking-[-0.04em] text-[var(--fg)]">
            Graph any repository
          </h1>
          <p className="mx-auto mb-0 max-w-[46ch] text-balance text-[var(--fg-muted)]">
            Paste a GitHub link to see how its packages and files fit together.
          </p>
        </div>

        <MotionReveal>
          <form onSubmit={onSubmit} noValidate>
            <Card padded={false}>
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="repository">
                  Repository
                </label>
                <input
                  id="repository"
                  name="repository"
                  ref={repositoryRef}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  placeholder="owner/repo or github.com/owner/repo…"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={error !== null}
                  aria-describedby="repository-error"
                  className="h-[52px] min-w-0 flex-1 rounded-[var(--radius-sm)] bg-transparent px-3.5 text-[1.0625rem] text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
                />
                <Button
                  type="submit"
                  size="lg"
                  disabled={!canSubmit}
                  className="h-12 w-full flex-none px-5 font-semibold transition-[background-color,opacity,transform] duration-[140ms] ease-[var(--ease)] disabled:bg-[var(--disabled)] disabled:text-[var(--card-muted)] disabled:opacity-100 sm:w-auto"
                >
                  {pending ? 'Checking…' : 'Analyze'}
                </Button>
              </div>

              <p
                id="repository-error"
                role={failure?.kind === 'rate-limit' ? 'status' : 'alert'}
                aria-live={failure?.kind === 'rate-limit' ? 'polite' : undefined}
                className="min-h-6 px-3.5 pt-1 text-left text-[var(--danger)] text-sm"
              >
                {error ?? failureMessage}
              </p>

              <details
                open={optionsOpen}
                onToggle={(event) => setOptionsOpen(event.currentTarget.open)}
                className="group"
              >
                <summary className="flex min-h-11 cursor-pointer list-none items-center px-3.5 text-[var(--card-muted)] text-sm transition-colors duration-[140ms] ease-[var(--ease)] hover:text-[var(--card-ink)]">
                  Branch or private access
                </summary>
                <div className="grid gap-2 px-1 pt-0 pb-2 sm:grid-cols-2">
                  <label className="sr-only" htmlFor="revision">
                    Branch, tag or commit
                  </label>
                  <input
                    id="revision"
                    name="revision"
                    value={revision}
                    onChange={(event) => setRevision(event.target.value)}
                    disabled={pending}
                    placeholder="Branch, tag or commit (optional)…"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-11 rounded-[var(--radius-sm)] bg-[var(--field)] px-3.5 text-body text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
                  />
                  <label className="sr-only" htmlFor="token">
                    GitHub token
                  </label>
                  <input
                    id="token"
                    name="token"
                    ref={tokenRef}
                    type="password"
                    onChange={(event) => setToken(event.target.value)}
                    disabled={pending}
                    placeholder="GitHub token, private repos only…"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={failure?.kind === 'private-access' && !hasToken}
                    aria-describedby="token-note"
                    className="h-11 rounded-[var(--radius-sm)] bg-[var(--field)] px-3.5 text-body text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
                  />
                </div>
                <p id="token-note" className="px-3.5 pb-2.5 text-[var(--card-muted)] text-sm">
                  The token stays in this tab's memory and is sent only as a request header.
                  Refreshing clears it.{hasToken ? ' A token is set.' : ''}
                </p>
              </details>
            </Card>
          </form>
        </MotionReveal>

        <MotionReveal>
          <fieldset
            className="mt-4 flex flex-wrap justify-center gap-2 border-0 p-0"
            aria-label="Example repositories"
          >
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                translate="no"
                onClick={() => fillExample(example)}
                className="min-h-11 sm:h-10 sm:min-h-0 rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-4 text-[var(--fg)] text-sm transition-colors duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
              >
                {example}
              </button>
            ))}
          </fieldset>
        </MotionReveal>

        <MotionReveal>
          <p className="mx-auto mt-4 w-fit rounded-[var(--radius-sm)] bg-[var(--chrome)] px-3 py-2 text-sm text-[var(--fg)]">
            On a GitHub repo? Replace <strong translate="no">github.com</strong> with{' '}
            <strong translate="no">gitg.xyz</strong> in the address bar.
          </p>
        </MotionReveal>
        <MotionReveal>
          <RecentSlot />
        </MotionReveal>
      </MotionEntrance>
    </Screen>
  );
}
