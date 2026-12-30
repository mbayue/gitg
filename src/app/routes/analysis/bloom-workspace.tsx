import '@/styles/bloom.css';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AnalysisView } from '@/api/contracts';
import { useShellMode } from '@/app/shell-mode';
import {
  nodeKey,
  type RepositoryAddress,
  repositoryLocation,
  type WorkspaceSearch,
  workspaceLocation,
} from '@/app/workspace-search';
import { getAnalysisGraph } from '@/modules/api';
import { type Bloom, findFiles, growBloom, isQuery, type Place } from '@/modules/bloom';
import { BloomCanvas } from '@/modules/bloom/bloom-canvas';
import { setBloom } from '@/modules/bloom/setting';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { type ParsedGraph, parseGraphBody } from '@/modules/graph';
import { useThemeStore } from '@/modules/theme';
import { type BloomActions, BloomTitle, FilePanel, FoundPanel, PlacePanel } from './bloom-panel';
import type { WorkspaceView } from './graph-workspace';

/** The flowers move above the words here; `styles/bloom.css` has the same limit. */
const COMPACT_QUERY = '(max-width: 719px), (max-width: 999px) and (min-height: 521px)';

function useMediaQuery(queryString: string): boolean {
  const [matches, setMatches] = useState(() => globalThis.matchMedia(queryString).matches);
  useEffect(() => {
    const query = globalThis.matchMedia(queryString);
    const onChange = (): void => setMatches(query.matches);
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [queryString]);
  return matches;
}

/** The browser's own bars take the page colour, and get today's back afterwards. */
function useThemeColor(): void {
  const theme = useThemeStore((state) => state.theme);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the token changes with the theme.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    const before = meta?.getAttribute('content') ?? '';
    const color = getComputedStyle(document.documentElement).getPropertyValue('--bloom-bg').trim();
    meta?.setAttribute('content', color);
    return () => meta?.setAttribute('content', before);
  }, [theme]);
}

/**
 * The Bloom view of a completed analysis (Spec #87): a repository as a flower
 * or a garden, and the open file beside its flower. It is shown instead of the
 * graph workspace while the hidden setting is on.
 */
export function BloomWorkspace({
  view,
  activeView,
  address,
}: {
  readonly view: AnalysisView;
  readonly activeView: WorkspaceView;
  readonly address?: RepositoryAddress | undefined;
}): ReactNode {
  useShellMode('workbench');
  useThemeColor();
  const epoch = useCredentialStore((state) => state.epoch);
  const graphQuery = useQuery({
    queryKey: ['analysis-graph', view.id, epoch],
    queryFn: ({ signal }) => getAnalysisGraph(view.id, { token: currentToken(), signal }),
    retry: false,
    staleTime: 60_000,
  });
  const graph = useMemo(
    () => (graphQuery.data === undefined ? null : parseGraphBody(graphQuery.data)),
    [graphQuery.data],
  );
  const bloom = useMemo(
    () => (graph === null ? null : growBloom(graph, view.repository.fullName)),
    [graph, view.repository.fullName],
  );
  return (
    <div className="bloom">
      <BloomHeader />
      {graph !== null && bloom !== null ? (
        <Garden graph={graph} bloom={bloom} view={view} activeView={activeView} address={address} />
      ) : (
        <main id="main" className="bloom-panel">
          <h1 translate="no" className="bloom-title">
            {view.repository.fullName}
          </h1>
          {graphQuery.isError ? (
            <>
              <p role="alert" className="bloom-lead">
                The garden could not be loaded.
              </p>
              <button
                type="button"
                className="bloom-button self-start"
                onClick={() => void graphQuery.refetch()}
              >
                Try again
              </button>
            </>
          ) : (
            <p role="status" className="bloom-lead">
              Loading the garden…
            </p>
          )}
        </main>
      )}
    </div>
  );
}

function BloomHeader(): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);
  return (
    <header className="bloom-head">
      <Link to="/" aria-label="gitg home" className="bloom-brand">
        gitg
      </Link>
      <Link to="/" className="bloom-action">
        New repository
      </Link>
      <button type="button" className="bloom-action" onClick={toggleTheme}>
        {theme === 'dark' ? 'Day' : 'Night'}
        <span className="sr-only"> colours</span>
      </button>
    </header>
  );
}

interface Spot {
  readonly place: Place;
  readonly file: number | null;
}

/** Reads where a person is from the address, so Back, a reload and a shared link all agree. */
function useSpot(
  bloom: Bloom,
  node: string | undefined,
  trail: readonly number[] | undefined,
): Spot {
  return useMemo(() => {
    const file = node === undefined ? undefined : bloom.fileByKey(node);
    if (file !== undefined) return { place: bloom.placeOfFile(file), file };
    if (Array.isArray(trail)) return { place: bloom.follow(trail), file: null };
    const folder = node?.replace(/^(folder|package):/, '');
    return {
      place: folder === undefined ? bloom.root : bloom.placeOfFolder(folder),
      file: null,
    };
  }, [bloom, node, trail]);
}

function backLabel({ place, file }: Spot): string | null {
  if (file !== null) return `Back to ${place.parent === null ? 'the whole flower' : place.name}`;
  if (place.parent === null) return null;
  return `Back to ${place.parent.parent === null ? 'the garden' : place.parent.name}`;
}

function pictureLabel({ place, file }: Spot, bloom: Bloom): string {
  if (file !== null) return `${bloom.files[file]?.path} as a petal, with its imports.`;
  if (place.garden === null) {
    return `${place.name} as one flower with ${bloom.flower(place).petals.length} petals.`;
  }
  return `${place.name} as a garden of ${place.garden.flowers.length} flowers.`;
}

function Garden({
  graph,
  bloom,
  view,
  activeView,
  address,
}: {
  readonly graph: ParsedGraph;
  readonly bloom: Bloom;
  readonly view: AnalysisView;
  readonly activeView: WorkspaceView;
  readonly address: RepositoryAddress | undefined;
}): ReactNode {
  const compact = useMediaQuery(COMPACT_QUERY);
  const dark = useThemeStore((state) => state.theme) === 'dark';
  const navigate = useNavigate();
  const { node } = useSearch({ strict: false });
  const trail = useLocation({ select: (location) => location.state.bloomTrail });
  const spot = useSpot(bloom, address ? nodeKey(node) : node, trail);
  const { place, file } = spot;

  const [text, setText] = useState('');
  const query = useDeferredValue(text);
  const found = useMemo(() => (isQuery(query) ? findFiles(bloom, query) : null), [bloom, query]);
  const foundFiles = useMemo(
    () => (found === null || found.files.length === 0 ? null : new Set(found.files)),
    [found],
  );

  const folderKeys = useMemo(
    () =>
      new Map(
        graph.nodes.flatMap(({ key, attributes }): [string, string][] =>
          attributes.kind === 'folder' || attributes.kind === 'package'
            ? [[attributes.path, key]]
            : [],
        ),
      ),
    [graph],
  );

  const go = useCallback(
    (next: Spot): void => {
      setText('');
      const key =
        next.file !== null
          ? bloom.files[next.file]?.key
          : next.place.parent !== null && next.place.folder !== null
            ? folderKeys.get(next.place.folder.path)
            : undefined;
      const search = (previous: WorkspaceSearch): WorkspaceSearch =>
        workspaceLocation(view.id, address, activeView, {
          ...previous,
          node: key,
          scope: undefined,
          trace: undefined,
          layout: undefined,
        }).search;
      void navigate({
        ...(address
          ? repositoryLocation(address, activeView)
          : { to: '/analyses/$analysisId' as const, params: { analysisId: view.id } }),
        search,
        // A file always leads to its own flower, so only a place needs its trail.
        state: { bloomTrail: next.file === null ? next.place.trail : undefined },
      });
    },
    [bloom, folderKeys, navigate, view.id, address, activeView],
  );

  const actions = useMemo(
    (): BloomActions => ({
      openFile: (next) => go({ place: bloom.placeOfFile(next), file: next }),
      openFlower: (garden, flower) => go({ place: bloom.inside(garden, flower), file: null }),
      openFolder: (path) => go({ place: bloom.placeOfFolder(path), file: null }),
    }),
    [bloom, go],
  );

  const back = useCallback((): void => {
    if (text !== '') setText('');
    else if (file !== null) go({ place, file: null });
    else if (place.parent !== null) go({ place: place.parent, file: null });
  }, [text, file, place, go]);

  const findRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') back();
      if (event.key !== '/' || event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      findRef.current?.focus();
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [back]);

  // The row or button that was used is gone afterwards, so the new title takes
  // the focus and a screen reader hears where it is.
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const shownSpot = useRef(spot);
  useEffect(() => {
    if (shownSpot.current.place === spot.place && shownSpot.current.file === spot.file) return;
    shownSpot.current = spot;
    if (panelRef.current !== null) panelRef.current.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [spot]);

  function openFirst(event: FormEvent): void {
    event.preventDefault();
    const now = findFiles(bloom, text);
    const [first] = now.files;
    const [folder] = now.folders;
    if (first !== undefined) actions.openFile(first);
    else if (folder !== undefined) actions.openFolder(folder.path);
  }

  const backText = backLabel(spot);
  const spotKey = `${place.trail.join('.')}/${file ?? ''}`;
  return (
    <>
      <BloomCanvas
        bloom={bloom}
        place={place}
        file={foundFiles === null ? file : null}
        found={foundFiles}
        label={pictureLabel(spot, bloom)}
        compact={compact}
        areaClassName="bloom-area"
        onOpenFlower={actions.openFlower}
        onOpenFile={actions.openFile}
      />
      <main id="main" ref={panelRef} className="bloom-panel">
        {backText !== null && (
          <button
            type="button"
            className="bloom-link bloom-back -mb-4 self-start"
            onClick={() => {
              setText('');
              go({ place: file === null ? (place.parent ?? place) : place, file: null });
            }}
          >
            {backText}
          </button>
        )}
        <BloomTitle bloom={bloom} place={place} file={file} view={view} headingRef={headingRef} />
        <search>
          <form className="bloom-field" onSubmit={openFirst}>
            <label htmlFor="bloom-find" className="sr-only">
              Find a file or folder
            </label>
            <input
              ref={findRef}
              id="bloom-find"
              type="text"
              value={text}
              placeholder="Find a file or folder"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
            />
            <button type="submit" className="bloom-button">
              Go
            </button>
          </form>
        </search>
        {found !== null ? (
          <FoundPanel key={query} bloom={bloom} found={found} dark={dark} actions={actions} />
        ) : file !== null ? (
          <FilePanel key={spotKey} bloom={bloom} file={file} dark={dark} actions={actions} />
        ) : (
          <PlacePanel
            key={spotKey}
            bloom={bloom}
            place={place}
            view={view}
            dark={dark}
            actions={actions}
          />
        )}
        <p className="bloom-small">
          Bloom is still being built. Summary and Ask are on{' '}
          <button
            type="button"
            className="bloom-inline"
            onClick={() => {
              setBloom(false);
              globalThis.location.reload();
            }}
          >
            today’s site
          </button>
          .
        </p>
      </main>
    </>
  );
}
