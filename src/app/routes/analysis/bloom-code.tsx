import { Tabs } from '@base-ui/react/tabs';
import { useQuery } from '@tanstack/react-query';
import {
  CatchBoundary,
  type HistoryState,
  useNavigate,
  useRouter,
  useSearch,
} from '@tanstack/react-router';
import {
  type ComponentProps,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AnalysisFile, AnalysisView } from '@/api/contracts';
import {
  pictureSearch,
  type RepositoryAddress,
  type WorkspaceSearch,
  workspaceLocation,
} from '@/app/workspace-search';
import { shortSha } from '@/modules/analysis';
import { ApiError, getAnalysisFile, getRepositoryFile } from '@/modules/api';
import { type Bloom, linksOf, type Paint } from '@/modules/bloom';
import { githubFileUrl } from '@/modules/code';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { type BloomActions, FileLinks } from './bloom-panel';

// CodeMirror is only downloaded once somebody opens a file.
const loadCodeView = () => import('@/modules/code/code-view');
const CodeView = lazy(loadCodeView);
type CodeViewProps = ComponentProps<typeof CodeView>;

const COUNT_FORMAT = new Intl.NumberFormat();
const KILOBYTE = 1024;
const SIZE_FORMAT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function sizeText(bytes: number): string {
  return bytes < KILOBYTE * KILOBYTE
    ? `${SIZE_FORMAT.format(Math.round(bytes / KILOBYTE))}\u00A0KB`
    : `${SIZE_FORMAT.format(bytes / KILOBYTE / KILOBYTE)}\u00A0MB`;
}

type OmittedReason = NonNullable<AnalysisFile['file']['omittedReason']>;

const OMITTED_REASONS: Record<OmittedReason, (size: number) => string> = {
  binary: () => 'This is a binary file, so there is no code to read.',
  too_large: (size) => `This file is ${sizeText(size)}. Files over 500\u00A0KB are not shown here.`,
};

const OPEN_OMITTED_COMPARE: Record<OmittedReason, string> = {
  binary: 'it has no lines to compare.',
  too_large: 'its lines are not compared either.',
};

const OLD_OMITTED_COMPARE: Record<OmittedReason, string> = {
  binary: 'a binary file',
  too_large: 'over 500\u00A0KB',
};

/** How the open file stands to the compared commit, if any. */
export type FileComparison =
  | { readonly kind: 'pending' }
  | { readonly kind: 'none' }
  | { readonly kind: 'new' }
  | { readonly kind: 'edited'; readonly since: string };

/** Why there is no code to read, or `null` when there is. */
function whyNoCode({ omittedReason, size, content }: AnalysisFile['file']): string | null {
  if (omittedReason !== undefined) return OMITTED_REASONS[omittedReason](size);
  if (content === null) return 'This file is not shown here.';
  return content === '' ? 'This file is empty.' : null;
}

const LINE_BREAK = /\r\n|\r|\n/;

function whyFailed(error: Error | null, sha: string): ReactNode {
  if (error instanceof ApiError && error.status === 404) {
    return (
      <>
        GitHub no longer has this file at commit <span translate="no">{shortSha(sha)}</span>, or the
        repository is private now.
      </>
    );
  }
  return error instanceof ApiError && error.status === 429
    ? 'GitHub is busy with too many requests. Try again in a few minutes.'
    : 'The code could not be loaded.';
}

/**
 * The open file beside its flower (Spec #87, ticket #94): its code at the
 * analysed commit, the files that import it, and the files it imports.
 */
export function FileSheet({
  bloom,
  file,
  paint,
  actions,
  importTab,
  reach,
  reachCount,
  onReach,
  history,
  commits,
  onHistory,
  ...code
}: {
  readonly bloom: Bloom;
  readonly file: number;
  readonly line: number | undefined;
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly paint: Paint;
  readonly importTab: HistoryState['bloomTab'];
  /** What the `Blast radius` tab shows; `null` while another tab is open. */
  readonly reach: ReactNode;
  readonly reachCount: number;
  /** The address says whether the `Blast radius` is open, so a shared link opens it. */
  readonly onReach: (isOpen: boolean) => void;
  /** What the `Commits` tab shows. */
  readonly history: ReactNode;
  /** How many there are, once that is known. */
  readonly commits: number | undefined;
  /** The commits are only counted for who opens their tab. */
  readonly onHistory: () => void;
  /** The file whose petal is under the pointer in the picture. */
  readonly pointed: number | null;
  /** How this file stands to the compared commit, if any. */
  readonly compared: FileComparison;
  readonly actions: BloomActions;
}): ReactNode {
  const { importedBy, imports } = useMemo(() => linksOf(bloom, file), [bloom, file]);
  const [tab, setTab] = useState<string>(importTab ?? 'code');
  return (
    <Tabs.Root
      value={reach === null ? tab : 'reach'}
      onValueChange={(next: string) => {
        if (next === 'commits') onHistory();
        if (next !== 'reach') setTab(next);
        if ((next === 'reach') !== (reach !== null)) onReach(next === 'reach');
      }}
      className="code-sheet"
    >
      <Tabs.List aria-label="About this file" className="code-tabs">
        <Tabs.Tab value="code" className="code-tab">
          Code
        </Tabs.Tab>
        <Tabs.Tab value="in" className="code-tab">
          <LinkSwatch files={importedBy} color="var(--bloom-in)" />
          Imported by{' '}
          <span className="code-tab-count">{COUNT_FORMAT.format(importedBy.length)}</span>
        </Tabs.Tab>
        <Tabs.Tab value="out" className="code-tab">
          <LinkSwatch files={imports} color="var(--bloom-out)" />
          Imports <span className="code-tab-count">{COUNT_FORMAT.format(imports.length)}</span>
        </Tabs.Tab>
        <Tabs.Tab value="reach" className="code-tab">
          Blast radius <span className="code-tab-extra">{COUNT_FORMAT.format(reachCount)}</span>
        </Tabs.Tab>
        <Tabs.Tab value="commits" className="code-tab">
          Commits{' '}
          {commits !== undefined && (
            <span className="code-tab-extra code-tab-commits">{COUNT_FORMAT.format(commits)}</span>
          )}
        </Tabs.Tab>
      </Tabs.List>
      {/* Kept, so the code is still at the same line after a look at the imports. */}
      <Tabs.Panel value="code" keepMounted tabIndex={-1} className="code-box">
        <Code bloom={bloom} paint={paint} file={file} actions={actions} {...code} />
      </Tabs.Panel>
      <Tabs.Panel value="in" className="code-links">
        <FileLinks
          bloom={bloom}
          paint={paint}
          actions={{ ...actions, openFile: (next) => actions.openFile(next, 'in') }}
          files={importedBy}
          none="No file imports it."
        />
      </Tabs.Panel>
      <Tabs.Panel value="out" className="code-links">
        <FileLinks
          bloom={bloom}
          paint={paint}
          actions={{ ...actions, openFile: (next) => actions.openFile(next, 'out') }}
          files={imports}
          none="It imports no other file here."
        />
      </Tabs.Panel>
      <Tabs.Panel value="reach" className="code-links">
        {reach}
      </Tabs.Panel>
      <Tabs.Panel value="commits" className="code-links">
        {history}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

/** The colour these imports have in the picture. */
function LinkSwatch({
  files,
  color,
}: {
  readonly files: readonly number[];
  readonly color: string;
}): ReactNode {
  return files.length === 0 ? null : (
    <span aria-hidden="true" className="code-swatch" style={{ background: color }} />
  );
}

/** The text of a file at a commit nobody has to have analyzed. */
function useOldFile(view: AnalysisView, sha: string | null, path: string) {
  const { owner, repo } = view.repository;
  const epoch = useCredentialStore((state) => state.epoch);
  return useQuery({
    queryKey: ['repository-file', `${owner}/${repo}`, epoch, sha, path],
    queryFn: ({ signal }) =>
      getRepositoryFile(owner, repo, { ref: sha ?? '', path }, { token: currentToken(), signal }),
    enabled: sha !== null,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function Code({
  bloom,
  paint,
  file,
  compared,
  view,
  address,
  actions,
  ...rest
}: {
  readonly bloom: Bloom;
  readonly paint: Paint;
  readonly file: number;
  readonly line: number | undefined;
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly pointed: number | null;
  readonly compared: FileComparison;
  readonly actions: BloomActions;
}): ReactNode {
  const path = bloom.files[file]?.path ?? '';
  const epoch = useCredentialStore((state) => state.epoch);
  const query = useQuery({
    queryKey: ['analysis-file', view.id, epoch, path],
    queryFn: ({ signal }) => getAnalysisFile(view.id, path, { token: currentToken(), signal }),
    retry: false,
    // A file at one commit never changes.
    staleTime: Number.POSITIVE_INFINITY,
  });
  const editedSince = compared.kind === 'edited' ? compared.since : null;
  const old = useOldFile(view, editedSince, path);
  const before = old.data?.data.file;

  const router = useRouter();
  const picture = usePicture();
  const targets = useMemo(
    () =>
      (bloom.imports[file] ?? []).flatMap((id) => {
        const target = bloom.files[id];
        if (target === undefined) return [];
        let href: string | undefined;
        return [
          {
            id,
            path: target.path,
            get href() {
              href ??= router.buildLocation(
                workspaceLocation(view.id, address, 'graph', { ...picture, node: target.key }),
              ).href;
              return href;
            },
            colors() {
              const day = paint.ofFile(id, false);
              const night = paint.ofFile(id, true);
              return day === undefined || night === undefined ? undefined : { day, night };
            },
          },
        ];
      }),
    [bloom, paint, file, router, view.id, address, picture],
  );

  const opened = query.data?.data.file;
  // The old lines would push the code away when they came later, so it waits for both.
  const isWaiting =
    compared.kind === 'pending' ||
    (editedSince !== null && old.isPending && opened?.omittedReason === undefined);
  return (
    <CodeBox
      view={view}
      address={address}
      sha={view.commitSha}
      path={path}
      node={bloom.files[file]?.key}
      opened={isWaiting ? undefined : opened}
      error={query.error}
      onRetry={() => void query.refetch()}
      before={compared.kind === 'new' ? '' : (before?.content ?? undefined)}
      note={
        editedSince === null || opened === undefined ? null : opened.omittedReason !== undefined ? (
          <p>
            It differs from commit <span translate="no">{shortSha(editedSince)}</span>, but{' '}
            {OPEN_OMITTED_COMPARE[opened.omittedReason]}
          </p>
        ) : old.isError && before === undefined ? (
          <p role="alert">
            The old lines could not be loaded.{' '}
            <button
              type="button"
              className="bloom-inline"
              disabled={old.isFetching}
              onClick={() => void old.refetch()}
            >
              {old.isFetching ? 'Trying again…' : 'Try again'}
            </button>
          </p>
        ) : before?.omittedReason !== undefined ? (
          <p>
            At commit <span translate="no">{shortSha(editedSince)}</span> it was{' '}
            {OLD_OMITTED_COMPARE[before.omittedReason]}, so its changed lines are not marked.
          </p>
        ) : null
      }
      targets={targets}
      onOpenFile={actions.openFile}
      onPointFile={actions.pointAt}
      {...rest}
    />
  );
}

const NO_TARGETS: CodeViewProps['targets'] = [];
const nothing = (): void => undefined;

/** A file that only the other commit has, as it was there. */
export function GoneSheet({
  view,
  address,
  path,
  line,
  sha,
}: {
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly path: string;
  readonly line: number | undefined;
  /** The commit that has it. */
  readonly sha: string;
}): ReactNode {
  const query = useOldFile(view, sha, path);
  return (
    <section aria-label="Code" className="code-sheet">
      <div className="code-box">
        <CodeBox
          view={view}
          address={address}
          sha={sha}
          path={path}
          node={`file:${path}`}
          opened={query.data?.data.file}
          error={query.error}
          onRetry={() => void query.refetch()}
          note={null}
          line={line}
          targets={NO_TARGETS}
          pointed={null}
          onOpenFile={nothing}
          onPointFile={nothing}
        />
      </div>
    </section>
  );
}

function usePicture(): ReturnType<typeof pictureSearch> {
  const { plant, colorBy, classes, compare, pull } = useSearch({ strict: false });
  return useMemo(
    () => pictureSearch({ plant, colorBy, classes, compare, pull }),
    [plant, colorBy, classes, compare, pull],
  );
}

/** The code of one file at one commit, or why there is none to read. */
function CodeBox({
  view,
  address,
  sha,
  path,
  node,
  opened,
  error,
  onRetry,
  before,
  note,
  line,
  ...code
}: Pick<CodeViewProps, 'targets' | 'pointed' | 'onOpenFile' | 'onPointFile' | 'before'> & {
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly sha: string;
  readonly path: string;
  /** What the address calls this file. */
  readonly node: string | undefined;
  /** Not there while it is still loading. */
  readonly opened: AnalysisFile['file'] | undefined;
  readonly error: Error | null;
  readonly onRetry: () => void;
  /** What is special about what is shown, above it. */
  readonly note: ReactNode;
  readonly line: number | undefined;
}): ReactNode {
  // Fetched next to the file, not after it. A failure is shown by the boundary below.
  useEffect(() => void loadCodeView().catch(() => undefined), []);

  // An empty file that had lines before still has those to show.
  const reason =
    opened === undefined || (opened.content === '' && before) ? null : whyNoCode(opened);
  const totalLines = useMemo(
    () =>
      opened?.content !== undefined && opened.content !== null && reason === null
        ? opened.content.split(LINE_BREAK).length
        : undefined,
    [opened?.content, reason],
  );
  const shownLine =
    line !== undefined && totalLines !== undefined ? Math.min(Math.max(1, line), totalLines) : line;

  const navigate = useNavigate();
  const router = useRouter();
  const picture = usePicture();

  function linkLine(next: number | undefined): void {
    void navigate({
      to: '.',
      search: (previous: WorkspaceSearch) => ({ ...previous, line: next }),
      replace: true,
      state: true,
    });
  }
  /** Names the commit, so the line is still the same one after the branch moves on. */
  async function copyLink(): Promise<void> {
    if (navigator.clipboard === undefined) throw new Error('Clipboard unavailable');
    const pinned = address && { ...address, sha: view.commitSha };
    const { href } = router.buildLocation(
      workspaceLocation(view.id, pinned, 'graph', { ...picture, node, line: shownLine }),
    );
    await navigator.clipboard.writeText(new URL(href, globalThis.location.origin).href);
  }

  // On a small screen the code starts below the title and may not fit under it,
  // so a link to a line brings it up.
  const boxRef = useRef<HTMLDivElement | null>(null);
  const linked = useRef(line !== undefined);
  const bringUp = useCallback((): void => {
    if (!linked.current) return;
    linked.current = false;
    const bottom = boxRef.current?.getBoundingClientRect().bottom ?? 0;
    if (bottom > globalThis.innerHeight) boxRef.current?.scrollIntoView({ block: 'start' });
  }, []);

  const gitHubLink = (
    <a
      href={githubFileUrl(view.repository, sha, path, reason === null ? shownLine : undefined)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Open on GitHub"
      translate="no"
      className="bloom-link"
    >
      GitHub
    </a>
  );
  const withoutTools = (words: ReactNode): ReactNode => (
    <>
      <div className="code-note">{words}</div>
      <div className="code-bar">{gitHubLink}</div>
    </>
  );
  const waiting = withoutTools(<p role="status">Opening the code…</p>);
  return (
    <div ref={boxRef} className="code-body">
      {opened === undefined ? (
        error !== null ? (
          withoutTools(
            <>
              <p role="alert">{whyFailed(error, sha)}</p>
              <button type="button" className="bloom-link" onClick={onRetry}>
                Try again
              </button>
            </>,
          )
        ) : (
          waiting
        )
      ) : reason !== null ? (
        withoutTools(
          <>
            <p>{reason}</p>
            {note}
          </>,
        )
      ) : (
        <CatchBoundary getResetKey={() => path} errorComponent={CodeViewError}>
          <Suspense fallback={waiting}>
            {note !== null && <div className="code-changes">{note}</div>}
            <CodeView
              text={opened.content ?? ''}
              before={before}
              path={path}
              line={shownLine}
              onShown={bringUp}
              onLine={linkLine}
              onCopyLink={copyLink}
              {...code}
            >
              {gitHubLink}
            </CodeView>
          </Suspense>
        </CatchBoundary>
      )}
    </div>
  );
}

/** The viewer's own files did not load; only a reload can ask for them again. */
function CodeViewError(): ReactNode {
  return (
    <div className="code-note">
      <p role="alert">The code viewer did not load.</p>
      <button type="button" className="bloom-link" onClick={() => globalThis.location.reload()}>
        Reload the page
      </button>
    </div>
  );
}
