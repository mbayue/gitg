import { DEFAULT_SEO_TITLE } from '@shared/seo';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  type FormEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useDocumentSeo } from '@/app/use-document-seo';
import {
  type StartFailure,
  type StartRequest,
  startFailure,
  useStartAnalysis,
} from '@/modules/analysis';
import { useCredentialStore } from '@/modules/credential';
import {
  createSubmitOnce,
  parseRepositoryInput,
  prefillRepository,
  toStartRequest,
} from '@/modules/repository-input';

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

/** The form that starts an `Analysis`, whatever it looks like. */
export interface EntryForm {
  readonly repositoryRef: RefObject<HTMLInputElement | null>;
  readonly tokenRef: RefObject<HTMLInputElement | null>;
  readonly value: string;
  readonly setValue: (value: string) => void;
  /** `owner/repo` of what is typed, once it is a repository. */
  readonly repository: string | null;
  readonly revision: string;
  readonly setRevision: (revision: string) => void;
  readonly setToken: (token: string) => void;
  readonly hasToken: boolean;
  readonly forgetToken: () => void;
  readonly optionsOpen: boolean;
  readonly setOptionsOpen: (isOpen: boolean) => void;
  readonly pending: boolean;
  readonly canSubmit: boolean;
  readonly isInvalid: boolean;
  readonly isRateLimited: boolean;
  readonly needsToken: boolean;
  /** What is wrong with the input, or why the last start failed. */
  readonly message: string | null;
  readonly fillExample: (example: string) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}

/**
 * The state behind the entry screen. Search parameters only fill the fields; an
 * `Analysis` starts when the person submits, and a second press while one is
 * starting is ignored.
 */
export function useEntryForm(): EntryForm {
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
  const clearToken = useCredentialStore((state) => state.clearToken);
  const startAnalysis = useStartAnalysis();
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
  // The wait is for starting an analysis, and opening a pull request starts none.
  const isWaiting = retryRemaining > 0 && (parsed.kind !== 'valid' || parsed.pull === undefined);
  const canSubmit = parsed.kind === 'valid' && !pending && !isWaiting;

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

  function forgetToken(): void {
    clearToken();
    // The field keeps its own text, so that the token is never in the page's state.
    if (tokenRef.current === null) return;
    tokenRef.current.value = '';
    tokenRef.current.focus();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (parsed.kind !== 'valid' || !canSubmit) return;
    if (parsed.pull !== undefined) {
      // What is stored already opens at once, and nothing is analyzed without asking.
      const { owner, repo, pull } = parsed;
      await navigate({
        to: '/$owner/$repo/pull/$number',
        params: { owner, repo, number: String(pull) },
      });
      return;
    }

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

  return {
    repositoryRef,
    tokenRef,
    value,
    setValue,
    repository: parsed.kind === 'valid' ? `${parsed.owner}/${parsed.repo}` : null,
    revision,
    setRevision,
    setToken,
    hasToken,
    forgetToken,
    optionsOpen,
    setOptionsOpen,
    pending,
    canSubmit,
    isInvalid: error !== null,
    isRateLimited: failure?.kind === 'rate-limit',
    needsToken: failure?.kind === 'private-access' && !hasToken,
    message: error ?? failureMessage,
    fillExample,
    onSubmit,
  };
}
