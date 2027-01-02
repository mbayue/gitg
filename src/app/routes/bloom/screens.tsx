import { Link, useSearch } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { BloomFrame } from '@/app/bloom-frame';
import { useDocumentSeo } from '@/app/use-document-seo';
import {
  failureExplanation,
  PROGRESS_STAGES,
  progressStageIndex,
  progressStageLabel,
  reconnectMessage,
  repositoryLabel,
  wantsTokenAgain,
} from '@/modules/analysis';
import type { Mood } from '@/modules/bloom/bloom-canvas';
import { useCredentialStore } from '@/modules/credential';
import { revisionText } from '@/modules/revision';
import { markWatched } from '@/modules/summary';
import { useAnalysisProgress } from '../analysis/use-analysis-progress';
import { useAnalyzeAgain } from '../analysis/use-analyze-again';
import { useUnavailable } from '../analysis/use-unavailable';
import { type NewRepositoryProps, useNewRepository } from '../use-new-repository';
import { usePull } from '../use-pull';
import { BloomMessage, Scenery, TokenField, usePlainFlower } from './message';

export { BloomHome } from './home';

/**
 * The messages of Bloom (Spec #87, ticket #95). Each says what happened and what
 * to do next. What they know and do comes from the hooks beside the workspace.
 */

const TOKEN_NOTE = 'The token stays in this tab’s memory and is gone when you refresh.';

/** A running `Analysis`. The flower opens as far as the work has come. */
export function BloomProgress({ view }: { readonly view: AnalysisView }): ReactNode {
  const { reconnect, gaveUp, retry } = useAnalysisProgress(view.id);
  useEffect(() => markWatched(view.id), [view.id]);
  const progress = Math.max(0, Math.min(100, view.progress));
  const mood = useMemo(
    (): Mood => ({
      // The petals next in line are already on their way.
      open: (around) => Math.max(0.14, Math.min(1, (progress / 100 - around) * 9 + 1)),
      isFaded: false,
    }),
    [progress],
  );
  const active = progressStageIndex(view.stage);
  const name = repositoryLabel(view);
  return (
    <BloomFrame>
      <Scenery bloom={usePlainFlower()} mood={mood} label={`A flower, ${progress}% open`} />
      <main id="main" tabIndex={-1} className="bloom-panel" data-message="">
        <div>
          <h1 className="bloom-title">
            {gaveUp ? (
              'Live updates stopped'
            ) : (
              <>
                Analyzing <span translate="no">{name.split('/')[1] ?? name}</span>
              </>
            )}
          </h1>
          <p translate="no" className="bloom-small mt-2">
            {name}, {revisionText(view)}
          </p>
        </div>
        {gaveUp && (
          <div role="alert">
            <p className="bloom-lead">
              The connection closed. The analysis may still be running, so nothing is lost.
            </p>
            <button type="button" className="home-go mt-4" onClick={retry}>
              Try again
            </button>
          </div>
        )}
        {reconnect !== null && (
          <p role="status" className="bloom-lead">
            {reconnectMessage(reconnect.attempt, reconnect.maxAttempts)}
          </p>
        )}
        <div>
          <div
            role="progressbar"
            aria-label="Analysis progress"
            aria-valuenow={view.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="grow-bar"
          >
            <div style={{ width: `${progress}%` }} />
          </div>
          <p aria-live="polite" aria-atomic="true" className="mt-2">
            {progressStageLabel(view.stage)}, {view.progress}%
          </p>
        </div>
        <ol>
          {PROGRESS_STAGES.map((stage, index) => {
            const state = index < active ? 'done' : index === active ? 'now' : 'next';
            return (
              <li key={stage} data-state={state} className="grow-stage">
                <span aria-hidden="true" className="bloom-petal" />
                <span className="flex-1">{stage}</span>
                <span className="bloom-row-value">
                  {state === 'done'
                    ? 'Done'
                    : state === 'next'
                      ? 'Waiting'
                      : gaveUp
                        ? 'Paused'
                        : 'In progress'}
                </span>
              </li>
            );
          })}
        </ol>
        <p>You can leave this page. Come back to this link and it picks up where it left off.</p>
        <ChangeToken />
        <Link to="/" className="bloom-link self-start">
          Choose another repository
        </Link>
      </main>
    </BloomFrame>
  );
}

/** A new token drops everything that was read with the old one. */
function ChangeToken(): ReactNode {
  const hasToken = useCredentialStore((state) => state.hasToken);
  const setToken = useCredentialStore((state) => state.setToken);
  const clearToken = useCredentialStore((state) => state.clearToken);
  return (
    <details className="home-options">
      <summary>Is it private? Change the token</summary>
      <TokenField
        onUse={setToken}
        note={`${TOKEN_NOTE} Enter it again to reopen a private result.`}
      />
      {hasToken && (
        <button type="button" className="bloom-link" onClick={clearToken}>
          Forget the token
        </button>
      )}
    </details>
  );
}

export function BloomStopped({
  view,
  kind,
}: {
  readonly view: AnalysisView;
  readonly kind: 'failed' | 'cancelled';
}): ReactNode {
  const { pending, message, analyzeAgain } = useAnalyzeAgain(view);
  const hasToken = useCredentialStore((state) => state.hasToken);
  const setToken = useCredentialStore((state) => state.setToken);
  return (
    <BloomMessage
      heading={kind === 'failed' ? 'This analysis failed' : 'This analysis was cancelled'}
      mood={kind === 'failed' ? 'wilted' : 'stopped'}
    >
      <p className="bloom-lead">
        {kind === 'cancelled'
          ? 'Nothing was saved. You can start it again at any time.'
          : failureExplanation(kind, view.errorCode)}
      </p>
      <p translate="no" className="bloom-small">
        {repositoryLabel(view)}, {revisionText(view)}
      </p>
      {wantsTokenAgain(view.errorCode) && (
        <TokenField
          onUse={setToken}
          note={hasToken ? `${TOKEN_NOTE} A token is set.` : TOKEN_NOTE}
        />
      )}
      <div className="home-actions">
        <button
          type="button"
          className="home-go"
          disabled={pending}
          onClick={() => void analyzeAgain()}
        >
          {pending ? 'Starting…' : 'Analyze again'}
        </button>
        <Link to="/" className="home-other">
          Choose another repository
        </Link>
      </div>
      <p role="alert" className="home-problem">
        {message}
      </p>
    </BloomMessage>
  );
}

export function BloomUnavailable({
  error,
  repository = false,
}: {
  readonly error: unknown;
  readonly repository?: boolean;
}): ReactNode {
  const { unavailable, ambiguous, unreachable, message, retrying, tryAgain, applyToken } =
    useUnavailable(error, repository);
  const hasToken = useCredentialStore((state) => state.hasToken);
  if (unavailable) {
    return (
      <BloomMessage
        heading={repository ? 'gitg can’t open this repository' : 'This result isn’t available'}
        mood={repository ? 'closed' : 'faded'}
      >
        <p className="bloom-lead">
          {repository
            ? 'Check the owner and the name. If the repository is private, enter a GitHub token that can read it.'
            : 'It may have expired, or it belongs to a private repository. Private results disappear an hour after they finish. Enter the token it was analyzed with, or start a new analysis.'}
        </p>
        {hasToken && (
          <p role="alert" className="font-semibold">
            The token you entered can’t open it either. Check it, or try another one.
          </p>
        )}
        <TokenField onUse={(token) => void applyToken(token)} note={TOKEN_NOTE} />
        <Link to="/" className="home-other self-start">
          {repository ? 'Back to search' : 'Start a new analysis'}
        </Link>
      </BloomMessage>
    );
  }
  return (
    <BloomMessage
      heading={
        ambiguous
          ? 'That commit is not clear'
          : unreachable
            ? 'gitg can’t be reached'
            : repository
              ? 'This repository didn’t load'
              : 'This analysis didn’t load'
      }
      mood={ambiguous ? 'closed' : 'apart'}
    >
      <p className="bloom-lead">
        {unreachable
          ? 'You may be offline. Check your connection, then try again.'
          : (message ?? 'Something went wrong on the way. Try again in a moment.')}
      </p>
      <div className="home-actions">
        {!ambiguous && (
          <button
            type="button"
            className="home-go"
            disabled={retrying}
            onClick={() => void tryAgain()}
          >
            {retrying ? 'Trying…' : 'Try again'}
          </button>
        )}
        <Link to="/" className="home-other">
          Back to search
        </Link>
      </div>
    </BloomMessage>
  );
}

export function BloomNotFound(): ReactNode {
  useDocumentSeo({
    title: 'Page not found — gitg',
    robots: 'noindex, nofollow',
    canonicalPath: '/',
  });
  return (
    <BloomMessage heading="Nothing grows here" mood="bare">
      <p className="bloom-lead">
        This address doesn’t match any page in <span translate="no">gitg</span>. Start with a
        repository instead.
      </p>
      <Link to="/" className="home-go self-start">
        Choose a repository
      </Link>
    </BloomMessage>
  );
}

export function BloomNewRepository(props: NewRepositoryProps): ReactNode {
  const { address, repository } = props;
  const { pending, analyze, message, refusal } = useNewRepository(props);
  const { pull: number } = useSearch({ strict: false });
  const { data: pull } = usePull(address.owner, address.repo, number);
  if (refusal !== null) return <BloomUnavailable error={refusal} repository />;
  return (
    <BloomMessage heading={<span translate="no">{repository.fullName}</span>} mood="bud">
      {repository.description && <p className="bloom-lead">{repository.description}</p>}
      <p className="bloom-small">
        {repository.private ? 'Private' : 'Public'}
        {repository.language && `, ${repository.language}`}, {repository.stars.toLocaleString()}{' '}
        {repository.stars === 1 ? 'star' : 'stars'}
      </p>
      {pull !== undefined && pull.head.sha === address.sha ? (
        <>
          {pull.title !== '' && (
            <p dir="auto" className="bloom-lead font-semibold">
              {pull.title}
            </p>
          )}
          <p>
            Nobody has analyzed pull request #{pull.number} yet. Its changes light up once that is
            done.
          </p>
        </>
      ) : (
        <p>
          Nobody has analyzed <code translate="no">{address.sha ?? repository.defaultBranch}</code>{' '}
          yet.
        </p>
      )}
      <div className="home-actions">
        <button type="button" className="home-go" disabled={pending} onClick={() => void analyze()}>
          {pending ? 'Starting…' : 'Analyze'}
        </button>
        <Link
          to="/"
          search={{ repo: repository.fullName, ref: address.sha }}
          className="home-other"
        >
          Choose another branch or commit
        </Link>
      </div>
      <p role="alert" className="home-problem">
        {message}
      </p>
    </BloomMessage>
  );
}

/** The part of the site that shows a `Repository` could not be downloaded, or broke. */
export function BloomLoadError(): ReactNode {
  return (
    <BloomMessage heading="The garden didn’t load" mood="apart">
      <p className="bloom-lead">
        Part of the site could not be loaded. Reload the page to try again.
      </p>
      <button type="button" className="home-go self-start" onClick={() => location.reload()}>
        Reload
      </button>
    </BloomMessage>
  );
}
