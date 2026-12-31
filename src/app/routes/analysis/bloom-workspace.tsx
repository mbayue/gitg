import '@/styles/bloom.css';
import { useQuery } from '@tanstack/react-query';
import {
  type HistoryState,
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from '@tanstack/react-router';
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
import {
  type Bloom,
  findFiles,
  growBloom,
  isPetal,
  isQuery,
  type Place,
  reachFinder,
  type Spread,
} from '@/modules/bloom';
import { BloomCanvas } from '@/modules/bloom/bloom-canvas';
import { setBloom } from '@/modules/bloom/setting';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { type ParsedGraph, parseGraphBody } from '@/modules/graph';
import { useThemeStore } from '@/modules/theme';
import { FileSheet } from './bloom-code';
import {
  type BloomActions,
  type BloomTab,
  BloomTitle,
  FoundPanel,
  PlacePanel,
} from './bloom-panel';
import { ReachPanel, useWave } from './bloom-reach';
import type { WorkspaceView } from './graph-workspace';

/** The flowers move above the words here; `styles/bloom.css` has the same limit. */
const COMPACT_QUERY = '(max-width: 719px), (max-width: 999px) and (min-height: 521px)';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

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
    const read = (token: string): string =>
      getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    const color = read('--bloom-bg');
    if (color !== '') meta?.setAttribute('content', color);
    return () => {
      const siteColor = read('--bg');
      if (siteColor !== '') meta?.setAttribute('content', siteColor);
    };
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
      <a href="#main" className="bloom-skip">
        Skip to content
      </a>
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
      <Link to="/" aria-label="gitg home" translate="no" className="bloom-brand">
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

/** A file under the pointer, on one side of the screen, to light up on the other. */
interface Pointed {
  readonly spot: Spot;
  readonly file: number | null;
  readonly on: 'panel' | 'picture';
}

interface TrailStep {
  readonly place: Place;
  readonly text: string;
  readonly name: boolean;
}

/** Ancestor places from root down to the immediate parent of the current spot. */
function trailOf({ place, file }: Spot): TrailStep[] {
  const parents: Place[] = [];
  for (
    let current = file === null ? place.parent : place;
    current !== null;
    current = current.parent
  ) {
    parents.push(current);
  }
  parents.reverse();
  return parents.map((ancestor) =>
    ancestor.parent === null
      ? {
          place: ancestor,
          text: ancestor.garden === null ? 'the whole flower' : 'the garden',
          name: false,
        }
      : { place: ancestor, text: ancestor.name, name: true },
  );
}

function pictureLabel({ place, file }: Spot, bloom: Bloom): string {
  if (file !== null) {
    const path = bloom.files[file]?.path ?? '';
    return isPetal(bloom, file)
      ? `${path} as a petal, with its imports.`
      : `${path} as a seed, without imports.`;
  }
  if (place.garden === null) {
    const flower = bloom.flower(place);
    const petals = flower.petals.length;
    if (petals === 0) {
      const seeds = flower.seeds.length;
      return `${place.name} as one flower with ${seeds} ${seeds === 1 ? 'seed' : 'seeds'}.`;
    }
    return `${place.name} as one flower with ${petals} ${petals === 1 ? 'petal' : 'petals'}.`;
  }
  const flowers = place.garden.flowers.length;
  return `${place.name} as a garden of ${flowers} ${flowers === 1 ? 'flower' : 'flowers'}.`;
}

function spreadLabel({ reach, route }: Spread, bloom: Bloom, folder: string | null): string {
  const nameOf = (file: number | undefined): string => bloom.files[file ?? -1]?.path ?? '';
  const from = folder ?? nameOf(reach.seeds[0]);
  if (route === null) {
    const files = reach.count === 1 ? '1 other file' : `${reach.count} other files`;
    return `The blast radius of ${from}: ${files}, spreading out in ${reach.steps.length} steps.`;
  }
  const to = nameOf(route.files.at(-1));
  return route.joined
    ? `The route of a change from ${from} to ${to}, through ${route.files.length} files.`
    : `${from} and ${to}, without a route between them.`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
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
  const { node, line, scope, trace } = useSearch({ strict: false });
  const trail = useLocation({ select: (location) => location.state.bloomTrail });
  const importTab = useLocation({ select: (location) => location.state.bloomTab });
  const spot = useSpot(bloom, address ? nodeKey(node) : node, trail);
  const { place, file } = spot;

  const finder = useMemo(() => reachFinder(graph, bloom), [graph, bloom]);
  const origin = (address ? nodeKey(node) : node) ?? '';
  const reach = useMemo(
    () => (/^(file|folder|package):/.test(origin) ? finder.reachOf(origin) : null),
    [finder, origin],
  );
  const targetKey = address ? nodeKey(trace) : trace;
  const linkedTarget = targetKey === undefined ? undefined : bloom.fileByKey(targetKey);
  // Old links name a route by its two ends alone.
  const target =
    linkedTarget === undefined || reach === null || reach.stepOf[linkedTarget] === 0
      ? null
      : linkedTarget;
  const openReach = scope === 'impact' || target !== null ? reach : null;
  const routes = useMemo(
    () => (reach === null || target === null ? [] : finder.routesTo(reach, target)),
    [finder, reach, target],
  );
  const [picked, setPicked] = useState({ routes, index: 0 });
  const routeIndex = picked.routes === routes ? picked.index : 0;
  const isStill = useMediaQuery(REDUCED_MOTION);
  const wave = useWave(target === null ? openReach : null, isStill);
  const { upTo } = wave;
  const spread = useMemo((): Spread | null => {
    if (openReach === null) return null;
    if (target === null) return { reach: openReach, upTo, route: null };
    const route = routes[routeIndex];
    const folder = route?.folders[0];
    return {
      reach: openReach,
      upTo,
      route:
        route === undefined
          ? { files: [...openReach.seeds.slice(0, 1), target], joined: false }
          : {
              files: route.files,
              joined: true,
              ...(folder != null && { folder: { path: folder, anchor: openReach.seeds[0] } }),
            },
    };
  }, [openReach, target, upTo, routes, routeIndex]);
  // The smallest place that hides nothing of what is shown.
  const spreadFiles = spread?.route?.files ?? null;
  const folderAnchor = spread?.route?.folder?.anchor;
  const widest = useMemo(
    () =>
      openReach === null
        ? null
        : bloom.placeOfFiles(
            spreadFiles === null
              ? [...openReach.seeds, ...openReach.steps.flat()]
              : folderAnchor === undefined
                ? spreadFiles
                : [folderAnchor, ...spreadFiles],
          ),
    [bloom, openReach, spreadFiles, folderAnchor],
  );
  const look = useLocation({ select: (location) => location.state.bloomLook });
  const looked = useMemo(
    () => (Array.isArray(look) && widest !== null ? bloom.follow(look) : widest),
    [bloom, look, widest],
  );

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

  const visit = useCallback(
    (
      change: Pick<WorkspaceSearch, 'node' | 'line' | 'scope' | 'trace'>,
      state: HistoryState,
      replace = false,
    ): void => {
      setText('');
      const search = (previous: WorkspaceSearch): WorkspaceSearch =>
        workspaceLocation(view.id, address, activeView, {
          ...previous,
          layout: undefined,
          ...change,
        }).search;
      void navigate({
        ...(address
          ? repositoryLocation(address, activeView)
          : { to: '/analyses/$analysisId' as const, params: { analysisId: view.id } }),
        search,
        state,
        replace,
      });
    },
    [navigate, view.id, address, activeView],
  );

  const go = useCallback(
    (next: Spot, tab?: BloomTab): void => {
      const key =
        next.file !== null
          ? bloom.files[next.file]?.key
          : next.place.parent !== null && next.place.folderPath !== null
            ? folderKeys.get(next.place.folderPath)
            : undefined;
      visit(
        {
          node: key,
          line: undefined,
          scope: tab === 'reach' ? 'impact' : undefined,
          trace: undefined,
        },
        {
          // A file always leads to its own flower, so only a place needs its trail.
          ...(next.file === null && { bloomTrail: next.place.trail }),
          ...(tab !== undefined && tab !== 'reach' && { bloomTab: tab }),
        },
      );
    },
    [bloom, folderKeys, visit],
  );

  const showReach = useCallback(
    (
      change: { from?: number; to?: number; look?: Place | undefined; isOpen?: boolean },
      replace = false,
    ): void =>
      visit(
        {
          node: change.from === undefined ? origin : bloom.files[change.from]?.key,
          line: change.from === undefined ? line : undefined,
          scope: change.isOpen === false ? undefined : 'impact',
          trace: change.to === undefined ? undefined : bloom.files[change.to]?.key,
        },
        {
          ...(file === null && { bloomTrail: place.trail }),
          ...(change.look && { bloomLook: change.look.trail }),
        },
        replace,
      ),
    [visit, bloom, origin, line, file, place],
  );

  // Pointing belongs to the spot it happened in: what was pointed at is gone after it.
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const pointedNow = pointed?.spot === spot ? pointed : null;
  const pointAt = useCallback(
    (file: number | null, on: Pointed['on']): void =>
      setPointed((current) =>
        // Leaving one side is told after arriving on the other.
        file === null && current?.on !== on ? current : { spot, file, on },
      ),
    [spot],
  );

  const actions = useMemo(
    (): BloomActions => ({
      openFile: (next, tab) => go({ place: bloom.placeOfFile(next), file: next }, tab),
      openFlower: (garden, flower) => go({ place: bloom.inside(garden, flower), file: null }),
      openFolder: (path) => go({ place: bloom.placeOfFolder(path), file: null }),
      pointAt: (next) => pointAt(next, 'panel'),
    }),
    [bloom, go, pointAt],
  );

  const back = useCallback((): void => {
    if (text !== '') setText('');
    else if (openReach !== null && looked !== widest) {
      showReach(target === null ? {} : { to: target });
    } else if (target !== null) showReach({});
    else if (openReach !== null) showReach({ isOpen: false });
    else if (file !== null) go({ place, file: null });
    else if (place.parent !== null) go({ place: place.parent, file: null });
  }, [text, file, place, go, openReach, looked, widest, target, showReach]);

  const findRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      if (event.key === 'Escape') back();
      if (event.key !== '/' || isEditableTarget(event.target)) return;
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

  const trailSteps = trailOf(spot);
  const onlyBack = trailSteps.length === 1 ? trailSteps[0] : undefined;
  const folder = file === null ? origin.replace(/^\w+:/, '') : null;
  const reachPanel =
    openReach === null ? null : (
      <ReachPanel
        key={origin}
        bloom={bloom}
        dark={dark}
        folder={folder}
        actions={{ ...actions, openFile: (next) => actions.openFile(next, 'reach') }}
        view={{
          reach: openReach,
          finder,
          wave,
          isStill,
          target,
          routes,
          routeIndex,
          showRoute: (index) => setPicked({ routes, index }),
          actions: {
            openRoute: (to) => showReach({ to }),
            openReverse: (from) => showReach({ from, ...(file !== null && { to: file }) }),
            closeRoute: () => showReach({}),
            seeAll:
              looked === widest ? null : () => showReach(target === null ? {} : { to: target }),
          },
        }}
      />
    );
  const spotKey = `${place.trail.join('.')}/${file ?? ''}`;
  const trailRow =
    onlyBack !== undefined ? (
      <button
        type="button"
        className={`bloom-link bloom-back ${file === null ? '-mb-4 self-start' : ''}`}
        onClick={() => {
          setText('');
          go({ place: onlyBack.place, file: null });
        }}
      >
        Back to {onlyBack.name ? <span translate="no">{onlyBack.text}</span> : onlyBack.text}
      </button>
    ) : trailSteps.length > 1 ? (
      <nav aria-label="Trail" className={`bloom-trail ${file === null ? '-mb-4' : ''}`}>
        <ol>
          {trailSteps.map((step, index) => (
            <li
              key={step.place.trail.join('.') || 'root'}
              className="flex min-w-0 items-center gap-1.5"
            >
              {index > 0 && (
                <span aria-hidden="true" className="opacity-65">
                  ›
                </span>
              )}
              <button
                type="button"
                className="bloom-link bloom-back"
                onClick={() => {
                  setText('');
                  go({ place: step.place, file: null });
                }}
              >
                {step.name ? (
                  <span translate="no">{step.text}</span>
                ) : index === 0 ? (
                  `${step.text[0]?.toUpperCase() ?? ''}${step.text.slice(1)}`
                ) : (
                  step.text
                )}
              </button>
            </li>
          ))}
        </ol>
      </nav>
    ) : null;
  const title = (
    <BloomTitle
      bloom={bloom}
      place={place}
      file={file}
      view={view}
      dark={dark}
      headingRef={headingRef}
    />
  );
  const find = (
    <search>
      <form className="bloom-field" onSubmit={openFirst}>
        <label htmlFor="bloom-find" className="sr-only">
          Find a file or folder
        </label>
        <input
          ref={findRef}
          id="bloom-find"
          name="find"
          type="search"
          value={text}
          placeholder={file === null ? 'Find a file or folder…' : 'Find a file…'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
        />
        {file === null && (
          <button type="submit" className="bloom-button">
            Go
          </button>
        )}
      </form>
    </search>
  );
  return (
    <>
      <BloomCanvas
        bloom={bloom}
        place={foundFiles === null ? (looked ?? place) : place}
        file={foundFiles === null ? file : null}
        found={foundFiles}
        spread={foundFiles === null ? spread : null}
        label={spread === null ? pictureLabel(spot, bloom) : spreadLabel(spread, bloom, folder)}
        compact={compact}
        areaClassName="bloom-area"
        marked={pointedNow?.on === 'panel' ? pointedNow.file : null}
        onOpenFlower={(garden, flower) => {
          // While a change is shown, another flower is only looked into: the file stays open.
          if (openReach === null || foundFiles !== null) actions.openFlower(garden, flower);
          else {
            const inside = bloom.inside(garden, flower);
            showReach({ look: inside, ...(target !== null && { to: target }) });
          }
        }}
        onOpenFile={actions.openFile}
        onPointFile={(next) => pointAt(next, 'picture')}
      />
      <main
        id="main"
        ref={panelRef}
        className="bloom-panel"
        data-file={file === null ? undefined : ''}
      >
        {file === null ? (
          <>
            {trailRow}
            {title}
            {find}
          </>
        ) : (
          <>
            <div className="bloom-top">
              {trailRow}
              {find}
            </div>
            {title}
          </>
        )}
        {found !== null ? (
          <FoundPanel query={query} bloom={bloom} found={found} dark={dark} actions={actions} />
        ) : file !== null ? (
          <FileSheet
            key={spotKey}
            bloom={bloom}
            file={file}
            line={line}
            view={view}
            address={address}
            dark={dark}
            importTab={line === undefined ? importTab : undefined}
            reach={reachPanel}
            reachCount={reach?.count ?? 0}
            onReach={(isOpen) => showReach({ isOpen }, true)}
            pointed={pointedNow?.on === 'picture' ? pointedNow.file : null}
            actions={actions}
          />
        ) : reachPanel !== null ? (
          <section aria-label="Blast radius">
            {reachPanel}
            <button
              type="button"
              className="bloom-link bloom-back"
              onClick={() => showReach({ isOpen: false })}
            >
              Back to the files
            </button>
          </section>
        ) : (
          <PlacePanel
            key={spotKey}
            bloom={bloom}
            place={place}
            view={view}
            dark={dark}
            actions={actions}
            reachCount={place.parent === null || reach === null ? null : reach.count}
            onOpenReach={() => showReach({})}
          />
        )}
        {file === null && (
          <p className="bloom-small">
            <span translate="no">Bloom</span> is still being built. Summary and Ask are on{' '}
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
        )}
      </main>
    </>
  );
}
