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
import { ApiError, getAnalysisFile } from '@/modules/api';
import { type Bloom, linksOf, type Paint } from '@/modules/bloom';
import { githubFileUrl } from '@/modules/code';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { type BloomActions, FileLinks } from './bloom-panel';

// CodeMirror is only downloaded once somebody opens a file.
const loadCodeView = () => import('@/modules/code/code-view');
const CodeView = lazy(loadCodeView);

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

/** Why there is no code to read, or `null` when there is. */
function whyNoCode({ omittedReason, size, content }: AnalysisFile['file']): string | null {
  if (omittedReason !== undefined) return OMITTED_REASONS[omittedReason](size);
  if (content === null) return 'This file is not shown here.';
  return content === '' ? 'This file is empty.' : null;
}

const LINE_BREAK = /\r\n|\r|\n/;

function whyFailed(error: Error): string {
  if (error instanceof ApiError && error.status === 404) {
    return 'GitHub no longer has this file at the analysed commit, or the repository is private now.';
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
  /** The file whose petal is under the pointer in the picture. */
  readonly pointed: number | null;
  readonly actions: BloomActions;
}): ReactNode {
  const { importedBy, imports } = useMemo(() => linksOf(bloom, file), [bloom, file]);
  const [tab, setTab] = useState<string>(importTab ?? 'code');
  return (
    <Tabs.Root
      value={reach === null ? tab : 'reach'}
      onValueChange={(next: string) => {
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
          Imported by {COUNT_FORMAT.format(importedBy.length)}
        </Tabs.Tab>
        <Tabs.Tab value="out" className="code-tab">
          <LinkSwatch files={imports} color="var(--bloom-out)" />
          Imports {COUNT_FORMAT.format(imports.length)}
        </Tabs.Tab>
        <Tabs.Tab value="reach" className="code-tab">
          Blast radius <span className="code-tab-extra">{COUNT_FORMAT.format(reachCount)}</span>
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

function Code({
  bloom,
  paint,
  file,
  line,
  view,
  address,
  pointed,
  actions,
}: {
  readonly bloom: Bloom;
  readonly paint: Paint;
  readonly file: number;
  readonly line: number | undefined;
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly pointed: number | null;
  readonly actions: BloomActions;
}): ReactNode {
  const path = bloom.files[file]?.path ?? '';
  const key = bloom.files[file]?.key;
  const epoch = useCredentialStore((state) => state.epoch);
  const query = useQuery({
    queryKey: ['analysis-file', view.id, epoch, path],
    queryFn: ({ signal }) => getAnalysisFile(view.id, path, { token: currentToken(), signal }),
    retry: false,
    // A file at one commit never changes.
    staleTime: Number.POSITIVE_INFINITY,
  });
  // Fetched next to the file, not after it. A failure is shown by the boundary below.
  useEffect(() => void loadCodeView().catch(() => undefined), []);

  const opened = query.data?.data.file;
  const reason = opened === undefined ? null : whyNoCode(opened);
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
  const search = useSearch({ strict: false });
  const picture = useMemo(
    () => pictureSearch({ plant: search.plant, colorBy: search.colorBy, classes: search.classes }),
    [search.plant, search.colorBy, search.classes],
  );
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
      workspaceLocation(view.id, pinned, 'graph', { ...picture, node: key, line: shownLine }),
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
      href={githubFileUrl(
        view.repository,
        view.commitSha,
        path,
        reason === null ? shownLine : undefined,
      )}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Open on GitHub"
      translate="no"
      className="bloom-link"
    >
      GitHub
    </a>
  );
  const withoutTools = (note: ReactNode): ReactNode => (
    <>
      <div className="code-note">{note}</div>
      <div className="code-bar">{gitHubLink}</div>
    </>
  );
  const waiting = withoutTools(<p role="status">Opening the code…</p>);
  return (
    <div ref={boxRef} className="code-body">
      {opened === undefined ? (
        query.isError ? (
          withoutTools(
            <>
              <p role="alert">{whyFailed(query.error)}</p>
              <button type="button" className="bloom-link" onClick={() => void query.refetch()}>
                Try again
              </button>
            </>,
          )
        ) : (
          waiting
        )
      ) : reason !== null ? (
        withoutTools(<p>{reason}</p>)
      ) : (
        <CatchBoundary getResetKey={() => path} errorComponent={CodeViewError}>
          <Suspense fallback={waiting}>
            <CodeView
              text={opened.content ?? ''}
              path={path}
              line={shownLine}
              targets={targets}
              pointed={pointed}
              onShown={bringUp}
              onLine={linkLine}
              onOpenFile={actions.openFile}
              onPointFile={actions.pointAt}
              onCopyLink={copyLink}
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
