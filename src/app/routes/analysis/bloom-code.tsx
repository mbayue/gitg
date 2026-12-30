import { useQuery } from '@tanstack/react-query';
import { CatchBoundary, useNavigate, useRouter } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef } from 'react';
import type { AnalysisFile, AnalysisView } from '@/api/contracts';
import {
  type RepositoryAddress,
  type WorkspaceSearch,
  workspaceLocation,
} from '@/app/workspace-search';
import { ApiError, getAnalysisFile } from '@/modules/api';
import type { Bloom } from '@/modules/bloom';
import { githubFileUrl } from '@/modules/code';
import { currentToken, useCredentialStore } from '@/modules/credential';

// CodeMirror is only downloaded once somebody opens a file.
const loadCodeView = () => import('@/modules/code/code-view');
const CodeView = lazy(loadCodeView);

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

/** The open file's code at the analysed commit, beside its flower (Spec #87, ticket #94). */
export function CodeSection({
  bloom,
  file,
  line,
  view,
  address,
  onOpenFile,
}: {
  readonly bloom: Bloom;
  readonly file: number;
  readonly line: number | undefined;
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly onOpenFile: (file: number) => void;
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

  const targets = useMemo(
    () => (bloom.imports[file] ?? []).map((id) => ({ id, path: bloom.files[id]?.path ?? '' })),
    [bloom, file],
  );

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
      workspaceLocation(view.id, pinned, 'graph', { node: key, line: shownLine }),
    );
    await navigator.clipboard.writeText(new URL(href, globalThis.location.origin).href);
  }

  // On a small screen the code starts below the title and may not fit under it,
  // so a link to a line brings it up.
  const boxRef = useRef<HTMLElement | null>(null);
  const linked = useRef(line !== undefined);
  const bringUp = useCallback((): void => {
    if (!linked.current) return;
    linked.current = false;
    const bottom = boxRef.current?.getBoundingClientRect().bottom ?? 0;
    if (bottom > globalThis.innerHeight) boxRef.current?.scrollIntoView({ block: 'start' });
  }, []);

  const lines = bloom.files[file]?.lines ?? 0;
  const waiting = (
    <p role="status" className="code-note" style={{ minHeight: `${Math.min(lines, 12) * 22}px` }}>
      Opening the code…
    </p>
  );
  return (
    <section ref={boxRef} aria-label="Code" className="code-section">
      <div className="code-box">
        {opened === undefined ? (
          query.isError ? (
            <div className="code-note">
              <p role="alert">{whyFailed(query.error)}</p>
              <button type="button" className="bloom-link" onClick={() => void query.refetch()}>
                Try again
              </button>
            </div>
          ) : (
            waiting
          )
        ) : reason !== null ? (
          <p className="code-note">{reason}</p>
        ) : (
          <CatchBoundary getResetKey={() => path} errorComponent={CodeViewError}>
            <Suspense fallback={waiting}>
              <CodeView
                text={opened.content ?? ''}
                path={path}
                line={shownLine}
                onShown={bringUp}
                targets={targets}
                onLine={linkLine}
                onOpenFile={onOpenFile}
                onCopyLink={copyLink}
              />
            </Suspense>
          </CatchBoundary>
        )}
      </div>
      <a
        href={githubFileUrl(
          view.repository,
          view.commitSha,
          path,
          reason === null ? shownLine : undefined,
        )}
        target="_blank"
        rel="noopener noreferrer"
        className="bloom-link"
      >
        <span>
          Open on <span translate="no">GitHub</span>
        </span>
      </a>
    </section>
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
