import { type MouseEvent, type ReactNode, useId, useMemo, useState } from 'react';
import type { AnalysisView, RepositoryHistory } from '@/api/contracts';
import { shortSha } from '@/modules/analysis';
import { linkCount, type Place } from '@/modules/bloom';
import { githubCommitsUrl, githubCommitUrl } from '@/modules/code';
import { type BloomHistory, findHotspots } from '@/modules/history';
import { formatRelativeTime } from '@/modules/recent';
import { count, type PanelProps, type Row, Rows } from './bloom-panel';
import { historyFailure, type useHistory } from './use-history';

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });

/** The days that are counted, which end with the open commit. */
const daysUpTo = ({ until }: RepositoryHistory): string =>
  `the 90 days up to ${DATE_FORMAT.format(new Date(until)).replaceAll(' ', '\u00A0')}`;

/** Who made how many commits. A history that was cut short only knows the least it can be. */
const madeBy = (
  { isComplete }: RepositoryHistory,
  { commits, people }: { readonly commits: number; readonly people: number },
): string =>
  `${isComplete ? '' : 'At least '}${count(commits, 'commit')} by ${count(people, 'person', 'people')}`;

/** What a row says about one file, or `null` while nothing is counted. */
export function commitWords(
  history: RepositoryHistory | undefined,
  read: BloomHistory | null,
): ((file: number) => string) | null {
  if (history === undefined || read === null) return null;
  return (file) => {
    const commits = read.countOf(file);
    if (history.isComplete) return count(commits, 'commit');
    return commits === 0 ? 'none counted' : `at least ${count(commits, 'commit')}`;
  };
}

const NEW_TAB = <span className="sr-only"> (in a new tab)</span>;

/** While the commits are not counted yet, or why they cannot be. */
export function HistoryWait({
  query: { error, refetch },
  onLeave,
}: {
  readonly query: ReturnType<typeof useHistory>;
  /** The button goes away when it is used, and would take the focus of a keyboard along. */
  readonly onLeave: () => void;
}): ReactNode {
  if (error === null) {
    return <p role="status">Counting the commits of the 90 days up to this one…</p>;
  }
  function tryAgain(event: MouseEvent): void {
    if (event.detail === 0) onLeave();
    void refetch();
  }
  return (
    <div>
      <p role="alert" className="font-bold">
        The commits could not be counted. {historyFailure(error)}
      </p>
      <button type="button" className="bloom-link" onClick={tryAgain}>
        Try again
      </button>
    </div>
  );
}

/** What the colours cannot say: how much was counted, and which files to look at first. */
export function HistoryPanel({
  bloom,
  paint,
  actions,
  place,
  history,
  read,
  only,
}: PanelProps & {
  readonly place: Place;
  /** The files that are lit up; `null` when all of them are. */
  readonly only: ReadonlySet<number> | null;
  readonly history: RepositoryHistory;
  readonly read: BloomHistory;
}): ReactNode {
  const headingId = useId();
  const hotspots = useMemo(
    () => findHotspots(bloom, read, place.files, only),
    [bloom, read, place.files, only],
  );
  const wordsOf = commitWords(history, read);
  const rowOf = (file: number): Row => {
    const entry = bloom.files[file];
    return {
      key: entry?.key ?? String(file),
      name: entry?.label ?? '',
      path: entry?.path ?? '',
      note: `complexity ${entry?.complexity} of 100`,
      value: wordsOf?.(file) ?? '',
      color: paint.ofFile(file),
      isSeed: linkCount(bloom, file) === 0,
      onOpen: () => actions.openFile(file),
      onPoint: (isPointed) => actions.pointAt(isPointed ? file : null),
    };
  };
  return (
    <>
      {place.parent === null && (
        <p className="bloom-lead">
          {history.commits === 0
            ? `No commit changed a file in ${daysUpTo(history)}.`
            : `${madeBy(history, history)} in ${daysUpTo(history)}.`}
        </p>
      )}
      {!history.isComplete && (
        <p className="font-bold">
          These are only the newest commits of{' '}
          {place.parent === null ? 'that time' : daysUpTo(history)}. The older ones could not be
          counted.
        </p>
      )}
      <section aria-labelledby={headingId}>
        <h2 id={headingId} className="bloom-heading">
          Complex files that change often
        </h2>
        {hotspots.length === 0 ? (
          <p>
            {history.isComplete ? 'None here.' : 'None among the newest commits.'} Tests are left
            out.
          </p>
        ) : (
          <>
            <p>A good place to look first. Tests are left out.</p>
            <Rows
              items={hotspots}
              rowOf={rowOf}
              moreLabel={`List all ${count(hotspots.length, 'file')}`}
            />
          </>
        )}
      </section>
    </>
  );
}

/** The newest commits that changed the open file, and who made them. */
export function FileHistory({
  view,
  path,
  file,
  query,
  history,
  read,
  onLeave,
}: {
  readonly view: AnalysisView;
  readonly path: string;
  readonly file: number;
  readonly query: ReturnType<typeof useHistory>;
  readonly history: RepositoryHistory | undefined;
  readonly read: BloomHistory | null;
  readonly onLeave: () => void;
}): ReactNode {
  const [now] = useState(() => Date.now());
  const onGitHub = (
    <a
      // The same link before and after counting, so that it keeps the focus.
      key="github"
      href={githubCommitsUrl(view.repository, view.commitSha, path)}
      target="_blank"
      rel="noopener noreferrer"
      className="bloom-link"
    >
      All commits on GitHub
      {NEW_TAB}
    </a>
  );
  if (history === undefined || read === null) {
    return (
      <>
        <HistoryWait query={query} onLeave={onLeave} />
        {onGitHub}
      </>
    );
  }
  const { commits, people, latest } = read.ofFile(file);
  return (
    <>
      <p>
        {commits > 0
          ? `${madeBy(history, { commits, people })} in ${daysUpTo(history)}.`
          : history.isComplete
            ? `No commit changed this file in ${daysUpTo(history)}.`
            : `None of the newest commits in ${daysUpTo(history)} changed this file.`}
        {!history.isComplete && ' Only the newest commits of that time could be counted.'} When a
        file is moved, its count starts again.
      </p>
      {latest.length > 0 && (
        <ol aria-label="Newest commits" className="commits">
          {latest.map(({ sha, title, author, committedAt }) => (
            <li key={sha}>
              <a
                dir="auto"
                href={githubCommitUrl(view.repository, sha)}
                target="_blank"
                rel="noopener noreferrer"
                className="bloom-link"
              >
                <span>
                  {title === '' ? (
                    <>
                      Commit <span translate="no">{shortSha(sha)}</span>
                    </>
                  ) : (
                    title
                  )}
                  {NEW_TAB}
                </span>
              </a>
              <span className="bloom-small">
                <time dateTime={committedAt} title={DATE_FORMAT.format(new Date(committedAt))}>
                  {formatRelativeTime(committedAt, now)}
                </time>
                , by <bdi translate="no">{author}</bdi>
              </span>
            </li>
          ))}
        </ol>
      )}
      {onGitHub}
    </>
  );
}
