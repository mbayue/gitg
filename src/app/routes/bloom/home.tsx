import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { BloomFrame } from '@/app/bloom-frame';
import type { Bloom } from '@/modules/bloom';
import type { Mood } from '@/modules/bloom/bloom-canvas';
import { type Example, growExample, loadExamples } from '@/modules/bloom/examples';
import { FlowerPortrait } from '@/modules/bloom/flower-portrait';
import { useRecent } from '@/modules/recent';
import { type EntryForm, useEntryForm } from '../use-entry-form';
import { Scenery, usePlainFlower } from './message';

const IN_BLOOM: Mood = { open: () => 1, isFaded: false };
const PORTRAIT_SIZE = 64;

/** `null` while the examples are on their way, and none when they cannot be had. */
function useExamples(): readonly Example[] | null {
  const [examples, setExamples] = useState<readonly Example[] | null>(null);
  useEffect(() => {
    let isGone = false;
    loadExamples().then(
      (loaded) => !isGone && setExamples(loaded),
      () => !isGone && setExamples([]),
    );
    return () => {
      isGone = true;
    };
  }, []);
  return examples;
}

/** Each garden is grown when it is first asked for, and then kept. */
const grown = new Map<Example, Bloom>();
function gardenOf(example: Example): Bloom {
  const bloom = grown.get(example) ?? growExample(example);
  grown.set(example, bloom);
  return bloom;
}

/** The home page (Spec #87, ticket #95): the form that starts an `Analysis`, among flowers. */
export function BloomHome(): ReactNode {
  const form = useEntryForm();
  const examples = useExamples();
  // The picture is the example in the box, and stays while something else is typed.
  const [shownName, setShownName] = useState<string | null>(null);
  const typed = examples?.find(({ name }) => name === form.repository?.toLowerCase())?.name;
  if (typed !== undefined && typed !== shownName) setShownName(typed);
  const shown = examples?.find(({ name }) => name === shownName) ?? examples?.[0];
  return (
    <BloomFrame>
      {shown !== undefined ? (
        <ExampleScenery example={shown} />
      ) : (
        examples !== null && <PlainScenery />
      )}
      <main id="main" tabIndex={-1} className="bloom-panel" data-home="">
        <h1 className="bloom-title">See your repository in bloom</h1>
        <p className="bloom-lead">
          Every file is a petal, longer when it has more lines. Every import is a thread through the
          middle. A large repository opens as a garden.
        </p>
        <HomeForm form={form} />
        <Examples
          examples={examples ?? []}
          shown={shown}
          disabled={form.pending}
          onUse={form.fillExample}
        />
        <p className="home-note">
          On a GitHub page? Change <strong translate="no">github.com</strong> to{' '}
          <strong translate="no">gitg.xyz</strong> in the address.
        </p>
        <RecentGardens />
      </main>
    </BloomFrame>
  );
}

function ExampleScenery({ example }: { readonly example: Example }): ReactNode {
  const bloom = useMemo(() => gardenOf(example), [example]);
  const flowers = bloom.root.garden?.flowers.length;
  return (
    <Scenery
      bloom={bloom}
      mood={IN_BLOOM}
      label={
        flowers === undefined
          ? `${example.name} as a flower`
          : `${example.name} as a garden of ${flowers} flowers`
      }
    />
  );
}

function PlainScenery(): ReactNode {
  return <Scenery bloom={usePlainFlower()} mood={IN_BLOOM} label="A flower" />;
}

function HomeForm({ form }: { readonly form: EntryForm }): ReactNode {
  return (
    <form onSubmit={form.onSubmit} noValidate>
      <div className="home-field">
        <label className="sr-only" htmlFor="repository">
          Repository
        </label>
        <input
          id="repository"
          name="repository"
          className="home-input"
          ref={form.repositoryRef}
          value={form.value}
          placeholder="owner/repo or a GitHub link"
          // Not disabled, which would take the focus away.
          readOnly={form.pending}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={form.isInvalid}
          aria-describedby="repository-error"
          onChange={(event) => form.setValue(event.target.value)}
        />
        <button type="submit" className="home-send" disabled={!form.canSubmit}>
          {form.pending ? 'Checking…' : 'Grow it'}
        </button>
      </div>
      <p
        id="repository-error"
        role={form.isRateLimited ? 'status' : 'alert'}
        aria-live={form.isRateLimited ? 'polite' : undefined}
        className="home-problem"
      >
        {form.message}
      </p>
      <details
        open={form.optionsOpen}
        onToggle={(event) => form.setOptionsOpen(event.currentTarget.open)}
        className="home-options"
      >
        <summary>
          Branch or private access
          {/* A branch from a link is easy to miss while it is folded away. */}
          {!form.optionsOpen && form.revision !== '' && (
            <span translate="no" className="home-branch">
              {form.revision}
            </span>
          )}
          {!form.optionsOpen && form.hasToken && <span className="home-branch">Token set</span>}
        </summary>
        <div className="bloom-field">
          <label className="sr-only" htmlFor="revision">
            Branch, tag or commit
          </label>
          <input
            id="revision"
            name="revision"
            value={form.revision}
            disabled={form.pending}
            placeholder="Branch, tag or commit"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => form.setRevision(event.target.value)}
          />
        </div>
        <div className="bloom-field">
          <label className="sr-only" htmlFor="token">
            GitHub token
          </label>
          <input
            id="token"
            name="token"
            ref={form.tokenRef}
            type="password"
            disabled={form.pending}
            placeholder="GitHub token, private repositories only"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={form.needsToken}
            aria-describedby="token-note"
            onChange={(event) => form.setToken(event.target.value)}
          />
        </div>
        <p id="token-note" className="home-note">
          The token stays in this tab’s memory and is gone when you refresh. It is only sent along
          with your requests.{form.hasToken ? ' A token is set.' : ''}
        </p>
        {form.hasToken && (
          <button
            type="button"
            className="bloom-link"
            disabled={form.pending}
            onClick={form.forgetToken}
          >
            Forget the token
          </button>
        )}
      </details>
    </form>
  );
}

function Examples({
  examples,
  shown,
  disabled,
  onUse,
}: {
  readonly examples: readonly Example[];
  readonly shown: Example | undefined;
  readonly disabled: boolean;
  readonly onUse: (name: string) => void;
}): ReactNode {
  return (
    <fieldset aria-label="Example repositories" disabled={disabled} className="home-examples">
      {examples.map((example) => (
        <button
          key={example.name}
          type="button"
          translate="no"
          className="home-example"
          title={example.name}
          aria-label={example.name}
          data-shown={example === shown ? '' : undefined}
          onClick={() => onUse(example.name)}
        >
          <Portrait example={example} />
          {example.name.split('/')[1]}
        </button>
      ))}
    </fieldset>
  );
}

function Portrait({ example }: { readonly example: Example }): ReactNode {
  const bloom = useMemo(() => gardenOf(example), [example]);
  return <FlowerPortrait bloom={bloom} size={PORTRAIT_SIZE} />;
}

/** Public repositories that somebody analyzed; each opens its saved result. */
function RecentGardens(): ReactNode {
  const { rows, state, problem, isBusy, more, retry } = useRecent();
  return (
    <section aria-labelledby="recent-heading">
      <div className="recent-top">
        <h2 id="recent-heading" className="bloom-heading">
          Recently analyzed
        </h2>
        {state === 'ready' && more !== null && (
          <button type="button" className="bloom-link" disabled={isBusy} onClick={more.run}>
            {more.label}
          </button>
        )}
      </div>
      {state === 'loading' ? (
        <p aria-busy="true">Loading recent analyses…</p>
      ) : state === 'failed' ? (
        <>
          <p role="alert">Recent analyses could not be loaded.</p>
          <button type="button" className="bloom-link" disabled={isBusy} onClick={retry}>
            Try again
          </button>
        </>
      ) : rows.length === 0 ? (
        <p>No public repository has a saved result yet. Yours can be the first.</p>
      ) : (
        <>
          <ul className="recent-list">
            {rows.map((row) => {
              const [owner = '', repo = ''] = row.fullName.split('/');
              return (
                <li key={row.analysisId}>
                  <Link to="/$owner/$repo" params={{ owner, repo }} className="bloom-row">
                    <span translate="no" className="bloom-row-name">
                      {row.fullName}
                    </span>
                    <span className="bloom-row-value">
                      <span translate="no">
                        {row.ref.startsWith(row.shortSha)
                          ? `commit ${row.shortSha}`
                          : `${row.ref} · ${row.shortSha}`}
                      </span>
                      {row.time !== '' && ` · ${row.time}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {problem !== null && <p role="alert">{problem}</p>}
        </>
      )}
      <p className="home-note">
        Everyone’s public results, not your history. Private repositories are never listed.
      </p>
    </section>
  );
}
