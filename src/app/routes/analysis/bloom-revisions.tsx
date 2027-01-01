import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import {
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AnalysisView, RevisionItem, RevisionKind } from '@/api/contracts';
import { pictureSearch, type RepositoryAddress, workspaceLocation } from '@/app/workspace-search';
import { shortSha } from '@/modules/analysis';
import { getSavedRepository, listRevisions } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { formatRelativeTime } from '@/modules/recent';
import {
  enteredRevision,
  isOpenedByCommit,
  joinRevisions,
  matchRevisions,
  typedCommit,
  typedRevision,
} from '@/modules/revision';
import { type Row, Rows } from './bloom-panel';
import { useCompareRevision } from './use-changes';
import { useOpenRevision } from './use-open-revision';

const KINDS: readonly {
  readonly kind: RevisionKind;
  readonly heading: string;
  readonly one: string;
  readonly many: string;
}[] = [
  { kind: 'branch', heading: 'Branches', one: 'branch', many: 'branches' },
  { kind: 'tag', heading: 'Tags', one: 'tag', many: 'tags' },
  { kind: 'commit', heading: 'Commits', one: 'commit', many: 'commits' },
];

const FIRST_REVISIONS = 8;
/** GitHub is asked for more names once the typing rests. */
const TYPING_RESTS_MS = 300;

/** The way back to the default branch, from the address of another commit. */
export function BackToDefault({
  view,
  address,
  mode,
}: {
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly mode: 'summary' | 'graph';
}): ReactNode {
  const epoch = useCredentialStore((state) => state.epoch);
  // The comparison was about the commit that this leaves.
  const { compare: _, ...picture } = pictureSearch(useSearch({ strict: false }));
  const { owner, repo } = view.repository;
  const latest = useQuery({
    queryKey: ['repository', `${owner}/${repo}`, epoch, 'latest'],
    queryFn: ({ signal }) =>
      getSavedRepository(owner, repo, undefined, { token: currentToken(), signal }),
    enabled: address?.sha !== undefined,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (address?.sha === undefined || latest.data === undefined) return null;
  const { repository, latestAnalysis } = latest.data.data;
  // Without a stored result of the default branch, its address shows another one.
  if (
    latestAnalysis?.ref !== repository.defaultBranch ||
    latestAnalysis.commitSha === view.commitSha
  )
    return null;
  return (
    <Link
      {...workspaceLocation('', { owner, repo }, mode, picture)}
      // An address without a view opens the garden.
      search={mode === 'summary' ? { ...picture, view: 'summary' } : picture}
      className="revision-back"
    >
      <span>
        Back to <span translate="no">{repository.defaultBranch}</span>
      </span>
    </Link>
  );
}

/** The line under the name of a `Repository`, which opens the choice of another `Revision`. */
export function RevisionLine({
  view,
  isOpen,
  onToggle,
  buttonRef,
}: {
  readonly view: AnalysisView;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
}): ReactNode {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="revision-line"
      aria-expanded={isOpen}
      onClick={onToggle}
    >
      <span>
        {isOpenedByCommit(view) ? (
          'Commit '
        ) : (
          <>
            <span translate="no">{view.ref}</span> at commit{' '}
          </>
        )}
        <span translate="no" className="bloom-code">
          {shortSha(view.commitSha)}
        </span>
      </span>{' '}
      <span className="revision-change">
        {isOpen ? 'Close' : 'Change'}
        <span className="sr-only">
          {isOpen ? ' the choice of branches, tags and commits' : ' branch, tag or commit'}
        </span>
      </span>
    </button>
  );
}

/** Starts a comparison with another `Revision`, changes it, and ends it. */
export function CompareLine({
  view,
  address,
  compare,
  isOpen,
  onToggle,
  buttonRef,
}: {
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  /** The commit SHA that the open one is compared with. */
  readonly compare: string | undefined;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
}): ReactNode {
  const { compare: _, ...picture } = pictureSearch(useSearch({ strict: false }));
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="revision-line"
        aria-expanded={isOpen}
        onClick={onToggle}
      >
        {isOpen && compare === undefined && <span>Compare with another</span>}
        {compare !== undefined && (
          <span>
            Compared with{' '}
            <span translate="no" className="bloom-code">
              {shortSha(compare)}
            </span>
          </span>
        )}{' '}
        <span className="revision-change">
          {isOpen ? 'Close' : compare === undefined ? 'Compare with another' : 'Change'}
          <span className="sr-only">
            {isOpen
              ? ' the choice of what to compare with'
              : compare === undefined
                ? ' branch, tag or commit'
                : ' what it is compared with'}
          </span>
        </span>
      </button>
      {compare !== undefined && !isOpen && (
        <Link {...workspaceLocation(view.id, address, 'graph', picture)} className="revision-back">
          Stop<span className="max-[480px]:sr-only">&nbsp;comparing</span>
        </Link>
      )}
    </>
  );
}

function useRested(text: string): string {
  const [rested, setRested] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setRested(text), TYPING_RESTS_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return rested;
}

function useRevisions(
  view: AnalysisView,
  query: { readonly kind: RevisionKind; readonly startsWith?: string; readonly from?: string },
  enabled = true,
) {
  const epoch = useCredentialStore((state) => state.epoch);
  const { owner, repo } = view.repository;
  return useQuery({
    queryKey: ['revisions', `${owner}/${repo}`, epoch, query],
    queryFn: async ({ signal }) =>
      (await listRevisions(owner, repo, query, { token: currentToken(), signal })).data,
    enabled,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

export type RevisionPurpose = 'open' | 'compare';

const PURPOSES: Readonly<
  Record<
    RevisionPurpose,
    {
      readonly label: string;
      readonly older: string;
      readonly verb: string;
      readonly busy: string;
      readonly chosen: string;
    }
  >
> = {
  open: {
    label: 'Branches, tags and commits',
    older: 'Paste an older commit SHA to open it.',
    verb: 'Open',
    busy: 'Opening',
    chosen: 'Open now',
  },
  compare: {
    label: 'Branches, tags and commits to compare with',
    older: 'Paste an older commit SHA to compare with it.',
    verb: 'Compare with',
    busy: 'Comparing with',
    chosen: 'Compared now',
  },
};

/** The branches, tags and newest commits of a `Repository`, to open it at one or compare with it. */
export function RevisionChoice({
  view,
  address,
  purpose,
  compare,
  onClose,
}: {
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly purpose: RevisionPurpose;
  /** The commit SHA that the open one is compared with. */
  readonly compare: string | undefined;
  readonly onClose: () => void;
}): ReactNode {
  const [kind, setKind] = useState<RevisionKind>('branch');
  const [text, setText] = useState('');
  const findId = useId();
  const findRef = useRef<HTMLInputElement>(null);
  const openRevision = useOpenRevision(view);
  const compareRevision = useCompareRevision(view, address);
  const { opening, message, forget, open } = purpose === 'open' ? openRevision : compareRevision;
  const say = PURPOSES[purpose];
  const chosen = purpose === 'open' ? view.commitSha : compare?.toLowerCase();
  const words = KINDS.find((entry) => entry.kind === kind) ?? KINDS[0];
  const from = isOpenedByCommit(view) ? undefined : view.ref;
  const list = useRevisions(view, {
    kind,
    ...(kind === 'commit' && from !== undefined && { from }),
  });
  const typed = text.trim();
  const rested = useRested(typed);
  const isMoreWanted =
    kind !== 'commit' && list.data?.hasMore === true && /^[^\s/]\S*$/.test(rested);
  const more = useRevisions(view, { kind, startsWith: rested }, isMoreWanted);

  const matches = useMemo(
    () =>
      matchRevisions(
        joinRevisions(
          list.data?.items ?? [],
          isMoreWanted && rested === typed ? (more.data?.items ?? []) : [],
        ),
        text,
      ),
    [list.data, more.data, isMoreWanted, rested, typed, text],
  );
  // Without the list, what was typed can still be opened.
  const unlisted = list.isPending ? null : typedRevision(matches, text, kind);
  const isLooking =
    kind !== 'commit' &&
    list.data?.hasMore === true &&
    typed !== '' &&
    (rested !== typed || more.isFetching);
  const wider = isMoreWanted && !isLooking ? more : null;
  const isCutShort = wider?.data?.hasMore === true;
  // GitHub tells capitals apart, so its answer is only complete for names that start as typed.
  const isAllFound =
    kind === 'commit' ||
    list.data?.hasMore !== true ||
    (wider?.isSuccess && !isCutShort && matches.every(({ ref }) => ref.startsWith(typed)));

  function pick(item: Pick<RevisionItem, 'ref' | 'sha'>): void {
    if (item.sha !== null && chosen?.startsWith(item.sha)) onClose();
    else void open(item);
  }

  function openTyped(event: FormEvent): void {
    event.preventDefault();
    const found = list.isPending || isLooking ? 'looking' : isAllFound ? 'all' : 'some';
    const entered = typed === '' ? null : enteredRevision(matches, typed, kind, found);
    if (entered !== null) pick(entered);
  }

  /** For a button that goes away: it would take the focus of a keyboard along. */
  function keepFocus(event: MouseEvent): void {
    if (event.detail === 0) findRef.current?.focus();
  }

  function tryAgain(event: MouseEvent, query: { readonly refetch: () => unknown }): void {
    keepFocus(event);
    void query.refetch();
  }

  function listStatus(): string {
    if (isLooking) return `Looking for more ${words?.many}…`;
    if (typed === '') {
      if (matches.length === 0) return `This repository has no ${words?.many}.`;
      return kind !== 'commit' && list.data?.hasMore
        ? `These are the first ${matches.length}. Type to find others.`
        : '';
    }
    if (message !== null || wider?.isError) return '';
    if (isCutShort) return `Too many ${words?.many} start with “${typed}”. Type more of the name.`;
    return matches.length === 0 ? `No ${words?.one} here matches “${typed}”.` : '';
  }

  const now = Date.now();
  const rowOf = (item: RevisionItem): Row => {
    const sha = item.sha === null ? '' : shortSha(item.sha);
    const isOpening = opening !== null && (opening === item.ref || opening === item.sha);
    const isOpen = item.sha === view.commitSha;
    const isChosen = chosen !== undefined && item.sha?.startsWith(chosen) === true;
    const state = isOpening
      ? purpose === 'open'
        ? 'Opening…'
        : 'Comparing…'
      : isChosen
        ? say.chosen
        : isOpen
          ? PURPOSES.open.chosen
          : undefined;
    const when = item.committedAt === null ? '' : formatRelativeTime(item.committedAt, now);
    return {
      key: item.ref,
      name: item.title === null ? item.ref : item.title || sha,
      ...(item.title !== null && { under: [sha, when].filter((part) => part !== '').join(' · ') }),
      ...((state ?? (item.title === null && sha)) && { value: state ?? sha }),
      // A commit is not compared with itself.
      ...((purpose === 'open' || !isOpen) && { onOpen: () => pick(item) }),
    };
  };

  return (
    <section aria-label={say.label} className="revision-choice">
      <fieldset className="flex flex-wrap gap-1.5">
        <legend className="sr-only">Show</legend>
        {KINDS.map((entry) => (
          <button
            key={entry.kind}
            type="button"
            className="sum-choice"
            aria-pressed={entry.kind === kind}
            onClick={() => {
              setKind(entry.kind);
              forget();
            }}
          >
            {entry.heading}
          </button>
        ))}
      </fieldset>
      <search>
        <form className="bloom-field" onSubmit={openTyped}>
          <label htmlFor={findId} className="sr-only">
            Find a {words?.one}
          </label>
          <input
            ref={findRef}
            id={findId}
            name="revision"
            type="search"
            value={text}
            placeholder={
              kind === 'commit' ? 'Find a message or commit SHA…' : `Find a ${words?.one}…`
            }
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => {
              setText(event.target.value);
              forget();
            }}
          />
        </form>
      </search>
      <p role="alert" className="revision-problem">
        {message}
      </p>
      {list.data === undefined && list.isError ? (
        <div>
          <p role="alert" className="mb-2">
            The {words?.many} could not be loaded.
          </p>
          <button
            type="button"
            className="bloom-link bloom-back"
            onClick={(event) => tryAgain(event, list)}
          >
            Try again
          </button>
        </div>
      ) : list.data === undefined ? (
        <p role="status">Loading {words?.many}…</p>
      ) : (
        <div aria-busy={opening !== null}>
          {kind === 'commit' && (
            <p className="bloom-small mb-2">
              The newest on <span translate="no">{from ?? list.data.defaultBranch}</span>.{' '}
              {say.older}
            </p>
          )}
          <Rows
            key={`${kind}/${typed}`}
            items={matches}
            first={FIRST_REVISIONS}
            rowOf={rowOf}
            moreLabel={`Show all ${matches.length}`}
          />
          <p role="status" className="bloom-small">
            {listStatus()}
          </p>
          {wider?.isError && (
            <div>
              <p role="alert" className="mb-2">
                GitHub could not be searched for more {words?.many}.
              </p>
              <button
                type="button"
                className="bloom-link bloom-back"
                onClick={(event) => tryAgain(event, more)}
              >
                Search again
              </button>
            </div>
          )}
        </div>
      )}
      {unlisted !== null && !isLooking && message === null && (
        <button
          type="button"
          className="bloom-link bloom-back"
          onClick={(event) => {
            keepFocus(event);
            // A commit can be stored already, a name is only known to GitHub.
            pick({ ref: unlisted, sha: typedCommit(unlisted, kind) });
          }}
        >
          <span>
            {opening === unlisted ? say.busy : say.verb} <span translate="no">{unlisted}</span>
            {opening === unlisted && '…'}
          </span>
        </button>
      )}
    </section>
  );
}
