import { useQuery } from '@tanstack/react-query';
import {
  type HistoryState,
  Link,
  type LinkProps,
  useLinkProps,
  useLocation,
  useNavigate,
  useSearch,
} from '@tanstack/react-router';
import {
  type FormEvent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AnalysisView } from '@/api/contracts';
import { BloomFrame, COMPACT_QUERY, REDUCED_MOTION, useMediaQuery } from '@/app/bloom-frame';
import {
  nodeKey,
  pictureSearch,
  type RepositoryAddress,
  repositoryLocation,
  type WorkspaceSearch,
  workspaceLocation,
} from '@/app/workspace-search';
import { shortSha } from '@/modules/analysis';
import { type AnswerGarden, communityLabel } from '@/modules/answer';
import { getAnalysisGraph } from '@/modules/api';
import {
  type Bloom,
  type ChangedPetals,
  filesOfTypes,
  findFiles,
  growBloom,
  isPetal,
  isQuery,
  type Place,
  paintOf,
  reachFinder,
  type Spread,
} from '@/modules/bloom';
import { BloomCanvas } from '@/modules/bloom/bloom-canvas';
import { type BloomChanges, readChanges } from '@/modules/changes';
import { currentToken, useCredentialStore } from '@/modules/credential';
import {
  type FocusGraphDirection,
  type ParsedGraph,
  parseFileClassesParam,
  parseGraphBody,
  resolveFocusGraph,
} from '@/modules/graph';
import { readHistory } from '@/modules/history';
import { revisionText } from '@/modules/revision';
import { useThemeStore } from '@/modules/theme';
import {
  ChangesLead,
  ChangesPanel,
  changeOfFile,
  changesLabel,
  fallenIn,
  goneWords,
} from './bloom-changes';
import { FileSheet, GoneSheet } from './bloom-code';
import { FileList } from './bloom-files';
import { commitWords, FileHistory, HistoryPanel, HistoryWait } from './bloom-history';
import {
  type BloomActions,
  type BloomTab,
  BloomTitle,
  count,
  FoundPanel,
  PlacePanel,
  Rows,
} from './bloom-panel';
import { PictureLegend, PictureMenus, TypeChoice } from './bloom-picture';
import { ReachPanel, useWave } from './bloom-reach';
import {
  BackToDefault,
  CompareLine,
  RevisionChoice,
  RevisionLine,
  type RevisionPurpose,
} from './bloom-revisions';
import { BloomSummary, type SummaryActions } from './bloom-summary';
import { changesFailure, useChanges } from './use-changes';
import { useHistory } from './use-history';

// Ask brings its own renderer, so it is only downloaded by who opens it.
const AskRail = lazy(() => import('./ask-rail').then((module) => ({ default: module.AskRail })));

type Mode = 'garden' | 'files' | 'ask' | 'summary';

/** An address without a view opens the garden; a link to a file or flower always shows that. */
function useMode(): Mode {
  const { view, node } = useSearch({ strict: false });
  return useLocation({
    select: ({ state }) =>
      state.bloomAsk === true
        ? 'ask'
        : view === 'files'
          ? 'files'
          : view === 'summary' && node === undefined && state.bloomTrail === undefined
            ? 'summary'
            : 'garden',
  });
}

/**
 * The Bloom view of a completed analysis (Spec #87): a repository as a flower
 * or a garden, and the open file beside its flower.
 */
export function BloomWorkspace({
  view,
  address,
}: {
  readonly view: AnalysisView;
  readonly address?: RepositoryAddress | undefined;
}): ReactNode {
  const mode = useMode();
  const { plant } = useSearch({ strict: false });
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
    () => (graph === null ? null : growBloom(graph, view.repository.fullName, plant)),
    [graph, view.repository.fullName, plant],
  );
  return (
    <BloomFrame
      head={
        <>
          <BloomNav view={view} address={address} mode={mode} />
          <Link to="/" className="bloom-action bloom-new">
            New repository
          </Link>
        </>
      }
    >
      {graph !== null && bloom !== null ? (
        <Garden graph={graph} bloom={bloom} view={view} mode={mode} address={address} />
      ) : (
        <main
          id="main"
          className="bloom-panel"
          data-wide={mode === 'summary' && graphQuery.isError ? '' : undefined}
        >
          <h1 translate="no" className="bloom-title">
            {view.repository.fullName}
          </h1>
          {mode === 'summary' && (
            <p className="bloom-small" translate="no">
              {revisionText(view)}
            </p>
          )}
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
              {mode === 'summary' && (
                <BloomSummary
                  view={view}
                  graph={null}
                  fileName={() => undefined}
                  colorOf={() => undefined}
                  actions={NO_SUMMARY_ACTIONS}
                />
              )}
            </>
          ) : (
            <p role="status" className="bloom-lead">
              Loading the garden…
            </p>
          )}
        </main>
      )}
    </BloomFrame>
  );
}

/** Without a graph nothing in the Summary can be opened, and it offers nothing to open. */
const NO_SUMMARY_ACTIONS: SummaryActions = {
  openNode: () => undefined,
  openRoute: () => undefined,
  lightCommunity: () => undefined,
  pointAt: () => undefined,
};

function BloomNav({
  view,
  address,
  mode,
}: {
  readonly view: AnalysisView;
  readonly address: RepositoryAddress | undefined;
  readonly mode: Mode;
}): ReactNode {
  const search = useSearch({ strict: false });
  const state = useLocation({ select: (location) => location.state });
  const { bloomTrail, bloomTab, bloomLook } = state;
  // Ask is about what is open, so going there and back again keeps it open.
  const here: HistoryState = {
    ...(bloomTrail && { bloomTrail }),
    ...(bloomTab && { bloomTab }),
    ...(bloomLook && { bloomLook }),
  };
  const picture = pictureSearch(search);
  const spot = mode === 'summary' ? picture : search;
  const place = workspaceLocation(view.id, address, 'graph', spot);
  // What a change reaches belongs to the garden; the list only has what is open.
  const node = mode === 'summary' ? undefined : search.node;
  const files = workspaceLocation(view.id, address, 'files', { ...picture, ...(node && { node }) });
  const root = workspaceLocation(view.id, address, 'graph', picture);
  const summary = {
    ...workspaceLocation(view.id, address, 'summary', {}),
    search: { ...picture, view: 'summary' as const },
  };
  return (
    <nav aria-label="Views" className="bloom-nav">
      <ViewLink
        text="Garden"
        isCurrent={mode === 'garden'}
        to={mode === 'ask' || mode === 'files' ? { ...place, state: here } : { ...root, state: {} }}
      />
      <ViewLink
        text="Files"
        isCurrent={mode === 'files'}
        to={{ ...files, state: bloomTrail ? { bloomTrail } : {} }}
      />
      <ViewLink
        text="Ask"
        isCurrent={mode === 'ask'}
        to={{ ...place, state: { ...here, bloomAsk: true } }}
      />
      <ViewLink text="Summary" isCurrent={mode === 'summary'} to={{ ...summary, state: {} }} />
    </nav>
  );
}

/** Two views can share an address, so which one is current is not left to the router. */
function ViewLink({
  text,
  isCurrent,
  to,
}: {
  readonly text: string;
  readonly isCurrent: boolean;
  readonly to: Omit<LinkProps, 'children'>;
}): ReactNode {
  const props = useLinkProps(to);
  return (
    <a {...props} aria-current={isCurrent ? 'page' : undefined} className="bloom-action">
      {text}
    </a>
  );
}

interface Spot {
  readonly place: Place;
  readonly file: number | null;
  /** The open file that only the other commit has, by its path. */
  readonly gone: string | null;
}

/** Reads where a person is from the address, so Back, a reload and a shared link all agree. */
function useSpot(
  bloom: Bloom,
  node: string | undefined,
  trail: readonly number[] | undefined,
  changes: BloomChanges | null,
): Spot {
  const fallen = useMemo(
    () => new Map(changes?.fallen.map((file) => [`file:${file.path}`, file])),
    [changes],
  );
  return useMemo(() => {
    const file = node === undefined ? undefined : bloom.fileByKey(node);
    if (file !== undefined) return { place: bloom.placeOfFile(file), file, gone: null };
    const gone = node === undefined ? undefined : fallen.get(node);
    if (gone !== undefined) {
      const { near, path } = gone;
      return {
        place: near === null ? bloom.root : bloom.placeOfFile(near),
        file: null,
        gone: path,
      };
    }
    if (Array.isArray(trail)) return { place: bloom.follow(trail), file: null, gone: null };
    const folder = node?.replace(/^(folder|package):/, '');
    return {
      place: folder === undefined ? bloom.root : bloom.placeOfFolder(folder),
      file: null,
      gone: null,
    };
  }, [bloom, node, trail, fallen]);
}

/** A file under the pointer, on one side of the screen, to light up on the other. */
interface Pointed {
  readonly spot: Spot;
  readonly file: number | null;
  readonly on: 'panel' | 'picture';
}

/** Files lit up from an `Answer` or the Summary, for as long as a person stays there. */
interface Lit {
  readonly spot: Spot;
  readonly mode: Mode;
  readonly label: string;
  readonly files: ReadonlySet<number>;
  /** The smallest place that shows all of them. */
  readonly widest: Place;
  /** The flower that is looked into, or `widest`. */
  readonly place: Place;
}

/** Says what is lit, so that nobody needs to see the picture for it. */
function litWords({ files, place, widest }: Lit): string {
  const lit = `${count(files.size, 'file')} lit up`;
  if (place !== widest) {
    const here = place.files.filter((file) => files.has(file)).length;
    return `${NUMBER_FORMAT.format(here)} of ${lit} here in ${place.name}`;
  }
  const { garden } = place;
  if (garden === null) return place.parent === null ? lit : `${lit}, all in ${place.name}`;
  const flowers = new Set([...files].map((file) => garden.flowerOf[file]));
  return `${lit}, in ${count(flowers.size, 'flower')}`;
}

const NUMBER_FORMAT = new Intl.NumberFormat();

interface TrailStep {
  readonly place: Place;
  readonly text: string;
  readonly name: boolean;
}

/** Ancestor places from root down to the immediate parent of the current spot. */
function trailOf({ place, file, gone }: Spot): TrailStep[] {
  const parents: Place[] = [];
  for (
    let current = file === null && gone === null ? place.parent : place;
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

function pictureLabel({ place, file }: Pick<Spot, 'place' | 'file'>, bloom: Bloom): string {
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

function spreadLabel({ reach, route }: Spread, bloom: Bloom, origin: string | null): string {
  const nameOf = (file: number | undefined): string => bloom.files[file ?? -1]?.path ?? '';
  const from = origin ?? nameOf(reach.seeds[0]);
  if (route === null) {
    const files = reach.count === 1 ? '1 other file' : `${reach.count} other files`;
    return `The blast radius of ${from}: ${files}, spreading out in ${reach.steps.length} steps.`;
  }
  const to = nameOf(route.files.at(-1));
  return route.joined
    ? `The route of a change from ${from} to ${to}, through ${route.files.length} files.`
    : `${from} and ${to}, without a route between them.`;
}

const NONE_CHANGED: ReadonlySet<number> = new Set();
/** What the petals wear until the comparison is there. */
const WAITING: ChangedPetals = { key: 'waiting', changeOf: new Map() };
const NONE_FALLEN: readonly never[] = [];

/** While the comparison in the address is not there yet, or why it cannot be. */
function CompareState({
  compare,
  error,
  isTrying,
  onRetry,
}: {
  readonly compare: string;
  readonly error: unknown;
  readonly isTrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (error === null) return <p role="status">Comparing with commit {shortSha(compare)}…</p>;
  return (
    <div>
      <p role="alert" className="font-bold">
        This could not be compared with commit {shortSha(compare)}. {changesFailure(error)}
      </p>
      <button type="button" className="bloom-link" onClick={onRetry}>
        {isTrying ? 'Trying again…' : 'Try again'}
      </button>
    </div>
  );
}

/** The id of the question box in `ask-rail.tsx`. */
const ASK_BOX = 'ask-question';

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
  mode,
  address,
}: {
  readonly graph: ParsedGraph;
  readonly bloom: Bloom;
  readonly view: AnalysisView;
  readonly mode: Mode;
  readonly address: RepositoryAddress | undefined;
}): ReactNode {
  const compact = useMediaQuery(COMPACT_QUERY);
  const dark = useThemeStore((state) => state.theme) === 'dark';
  const navigate = useNavigate();
  const { node, line, scope, trace, colorBy, classes, compare, pull } = useSearch({
    strict: false,
  });
  const comparison = useChanges(view, compare);
  const changes = compare === undefined ? undefined : comparison.data;
  // The flower waits without colours, so that it lights up once and nothing jumps.
  const isWaiting = compare !== undefined && comparison.isPending;
  const read = useMemo(
    (): BloomChanges | null => (changes === undefined ? null : readChanges(bloom, changes)),
    [bloom, changes],
  );
  const changedFiles = useMemo(
    () => (isWaiting ? NONE_CHANGED : read === null ? null : new Set(read.changeOf.keys())),
    [isWaiting, read],
  );
  const types = useMemo(() => {
    const picked = parseFileClassesParam(classes) ?? [];
    return picked.length === 0 ? null : new Set(picked);
  }, [classes]);
  // The colours of flowers say nothing about types, so a link that names only types gets theirs.
  const coloring =
    colorBy !== undefined && colorBy !== 'community' ? colorBy : types === null ? 'flower' : 'type';
  const ofTypes = useMemo(
    () => (types === null ? null : filesOfTypes(bloom, types)),
    [bloom, types],
  );
  // Counting commits takes the server a download, so it waits until somebody wants to see them.
  const [wantsHistory, setWantsHistory] = useState(false);
  const historyQuery = useHistory(
    view,
    // A comparison has colours of its own, unless there is none to show.
    wantsHistory || (coloring === 'commits' && !isWaiting && read === null),
  );
  const history = historyQuery.data;
  const readCommits = useMemo(
    () => (history === undefined ? null : readHistory(bloom, history)),
    [bloom, history],
  );
  const shownCommits = coloring === 'commits' ? readCommits : null;
  const paint = useMemo(
    () => paintOf(bloom, coloring, dark, isWaiting ? WAITING : read, shownCommits),
    [bloom, coloring, dark, isWaiting, read, shownCommits],
  );
  const trail = useLocation({ select: (location) => location.state.bloomTrail });
  const importTab = useLocation({ select: (location) => location.state.bloomTab });
  // A count that was cut short would look like a low one.
  const wholeCommits = history?.isComplete === true ? readCommits : null;
  const spot = useSpot(bloom, address ? nodeKey(node) : node, trail, read);
  const { place, file, gone } = spot;
  const fileCommits = file === null ? undefined : wholeCommits?.countOf(file);
  // While two commits are compared, the colours are about that.
  const showsCommits = coloring === 'commits' && !isWaiting && read === null;
  const commitsOf = useMemo(
    () => (showsCommits ? commitWords(history, readCommits) : null),
    [showsCommits, history, readCommits],
  );

  const finder = useMemo(() => reachFinder(graph, bloom), [graph, bloom]);
  const origin = (address ? nodeKey(node) : node) ?? '';
  // Without a file or folder in the address, it is everything that is different.
  const isComparison = origin === '' && read !== null;
  const reach = useMemo(
    () =>
      isComparison && read !== null
        ? // Files that are gone are in no flower, so nothing can spread from them.
          read.changeOf.size === 0
          ? null
          : finder.reachOfFiles([...read.changeOf.keys()])
        : /^(file|folder|package):/.test(origin)
          ? finder.reachOf(origin)
          : null,
    [finder, origin, isComparison, read],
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

  const [typed, setText] = useState('');
  // Only the garden and the list have the find box; what was typed there says nothing about the other views.
  const text = mode === 'garden' || mode === 'files' ? typed : '';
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
      change: Pick<WorkspaceSearch, 'node' | 'line' | 'scope' | 'trace' | 'plant' | 'colorBy'>,
      state: HistoryState,
      replace = false,
      into: 'graph' | 'files' = mode === 'files' ? 'files' : 'graph',
    ): void => {
      // The list keeps what it was filtered by, to open one match after the other.
      if (into !== 'files') setText('');
      const search = (previous: WorkspaceSearch): WorkspaceSearch =>
        workspaceLocation(view.id, address, into, {
          ...previous,
          layout: undefined,
          ...change,
        }).search;
      void navigate({
        ...(address
          ? repositoryLocation(address, 'graph')
          : { to: '/analyses/$analysisId' as const, params: { analysisId: view.id } }),
        search,
        state,
        replace,
      });
    },
    [navigate, view.id, address, mode],
  );

  const go = useCallback(
    (next: Pick<Spot, 'place' | 'file'>, tab?: BloomTab): void => {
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
          node: change.from === undefined ? origin || undefined : bloom.files[change.from]?.key,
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

  const [litNow, setLit] = useState<Lit | null>(null);
  const lit = litNow?.spot === spot && litNow.mode === mode ? litNow : null;
  const diagnosticPaths = useMemo(
    () => new Set((view.diagnostics ?? []).flatMap(({ path }) => (path === null ? [] : [path]))),
    [view.diagnostics],
  );
  const fileName = useCallback(
    (key: string): string | undefined => {
      const at = bloom.fileByKey(key);
      return at === undefined ? undefined : bloom.files[at]?.label;
    },
    [bloom],
  );
  const lightUp = useCallback(
    (direction: FocusGraphDirection, name?: string): void => {
      const resolved = resolveFocusGraph(graph, direction, { diagnosticPaths });
      const { ids } = resolved;
      const label =
        name ??
        (direction.kind === 'community'
          ? communityLabel({ fileName }, graph, direction.community)
          : resolved.label);
      const files = ids.flatMap((id) => bloom.fileByKey(id) ?? []);
      if (files.length === 0) return;
      const widest = bloom.placeOfFiles(files);
      setLit({ spot, mode, label, files: new Set(files), widest, place: widest });
    },
    [graph, bloom, fileName, diagnosticPaths, spot, mode],
  );
  /** Opens anything the graph names; in Ask it stays beside the `Answer`. */
  const openNode = useCallback(
    (key: string, how: 'open' | 'ask' | 'reach' = 'open'): void => {
      if (!graph.nodes.some((candidate) => candidate.key === key)) return;
      visit(
        {
          node: key,
          line: undefined,
          scope: how === 'reach' ? 'impact' : undefined,
          trace: undefined,
        },
        how === 'ask' ? { bloomAsk: true } : {},
      );
    },
    [graph, visit],
  );
  const summaryActions = useMemo(
    (): SummaryActions => ({
      openNode,
      openRoute: (from, to) =>
        visit({ node: from, line: undefined, scope: 'impact', trace: to }, {}),
      lightCommunity: (community, name) => lightUp({ kind: 'community', community }, name),
      pointAt: (key) => pointAt(key === null ? null : (bloom.fileByKey(key) ?? null), 'panel'),
    }),
    [openNode, visit, lightUp, bloom, pointAt],
  );
  const petalColorOf = useCallback(
    (key: string): string | undefined => {
      const at = bloom.fileByKey(key);
      return at === undefined ? undefined : paint.ofFile(at);
    },
    [bloom, paint],
  );
  const pointAtNode = summaryActions.pointAt;
  const answerGarden = useMemo(
    (): AnswerGarden => ({
      fileName,
      rows: ({ items, rowOf, first }) => (
        <Rows
          items={items}
          first={first}
          moreLabel={`Show all ${NUMBER_FORMAT.format(items.length)}`}
          rowOf={(item) => {
            const { nodeId, petalOf = nodeId, onUse, ...row } = rowOf(item);
            return {
              ...row,
              ...(onUse !== undefined && { onOpen: onUse }),
              ...(petalOf !== undefined && { color: petalColorOf(petalOf) }),
              ...(nodeId !== undefined && {
                onPoint: (isPointed) => pointAtNode(isPointed ? nodeId : null),
              }),
            };
          }}
        />
      ),
    }),
    [fileName, petalColorOf, pointAtNode],
  );
  const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(() => new Set());
  const treeRef = useRef<HTMLDivElement | null>(null);
  const isFinger = useMediaQuery('(pointer: coarse)');
  // Stays there once opened, so a stream and the answers so far survive a look at the garden.
  const [hasAsked, setHasAsked] = useState(false);
  if (mode === 'ask' && !hasAsked) setHasAsked(true);

  const actions = useMemo(
    (): BloomActions => ({
      openFile: (next, tab) => go({ place: bloom.placeOfFile(next), file: next }, tab),
      openFlower: (garden, flower) => go({ place: bloom.inside(garden, flower), file: null }),
      openFolder: (path) => go({ place: bloom.placeOfFolder(path), file: null }),
      pointAt: (next) => pointAt(next, 'panel'),
    }),
    [bloom, go, pointAt],
  );

  /** Leaves the list for the code of a file. */
  const readFile = useCallback(
    (next: number): void =>
      visit(
        { node: bloom.files[next]?.key, line: undefined, scope: undefined, trace: undefined },
        {},
        false,
        'graph',
      ),
    [visit, bloom],
  );

  const openGone = useCallback(
    (path: string): void =>
      visit(
        { node: `file:${path}`, line: undefined, scope: undefined, trace: undefined },
        {},
        false,
        'graph',
      ),
    [visit],
  );

  const closeAsk = useCallback(
    (): void =>
      visit(
        { node: origin === '' ? undefined : origin, line, scope, trace },
        file === null ? { bloomTrail: place.trail } : {},
      ),
    [visit, origin, line, scope, trace, file, place],
  );

  // The choice of another branch, tag or commit belongs to where it was opened, until one is
  // compared with.
  const [choosingAt, setChoosingAt] = useState<{
    spot: Spot;
    mode: Mode;
    top: number;
    purpose: RevisionPurpose;
    compare: string | undefined;
  } | null>(null);
  const isChoosing =
    choosingAt?.spot === spot &&
    choosingAt.mode === mode &&
    choosingAt.compare === compare &&
    (mode === 'summary' || (mode === 'garden' && openReach === null)) &&
    file === null &&
    gone === null &&
    place.parent === null;
  const choosing = isChoosing ? choosingAt.purpose : null;
  const revisionRef = useRef<HTMLButtonElement | null>(null);
  const compareRef = useRef<HTMLButtonElement | null>(null);
  /** Without `top` the name would move away from under the pointer. */
  function openChoice(purpose: RevisionPurpose): void {
    const part = revisionRef.current?.closest<HTMLElement>('.bloom-panel > *');
    setChoosingAt({ spot, mode, top: part?.offsetTop ?? 0, purpose, compare });
  }
  const closeChoice = useCallback((): void => {
    setChoosingAt(null);
    // What had the focus is gone afterwards.
    const opener = choosing === 'compare' ? compareRef : revisionRef;
    opener.current?.focus({ preventScroll: true });
  }, [choosing]);

  // The row or link that was used to compare, or to stop it, is gone afterwards.
  const shownCompare = useRef(compare);
  useEffect(() => {
    if (shownCompare.current === compare) return;
    shownCompare.current = compare;
    // Stopping a comparison returns to the original address. Keep the old picker closed.
    setChoosingAt(null);
    if (document.activeElement === document.body)
      compareRef.current?.focus({ preventScroll: true });
  }, [compare]);

  const back = useCallback((): void => {
    if (isChoosing) closeChoice();
    else if (text !== '') setText('');
    else if (lit !== null) setLit(lit.place === lit.widest ? null : { ...lit, place: lit.widest });
    else if (mode === 'ask') {
      closeAsk();
    } else if (mode === 'summary') go({ place, file: null });
    else if (openReach !== null && looked !== widest) {
      showReach(target === null ? {} : { to: target });
    } else if (target !== null) showReach({});
    else if (openReach !== null) showReach({ isOpen: false });
    else if (file !== null || gone !== null) go({ place, file: null });
    else if (place.parent !== null) go({ place: place.parent, file: null });
  }, [
    isChoosing,
    closeChoice,
    text,
    lit,
    mode,
    closeAsk,
    file,
    gone,
    place,
    go,
    openReach,
    looked,
    widest,
    target,
    showReach,
  ]);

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
      const isAskBox = event.target instanceof HTMLInputElement && event.target.id === ASK_BOX;
      if (event.key === 'Escape' && !isAskBox) back();
      if (event.key !== '/' || isEditableTarget(event.target)) return;
      const box = mode === 'ask' ? document.getElementById(ASK_BOX) : findRef.current;
      if (box === null) return;
      event.preventDefault();
      box.focus();
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [back, mode]);

  // The row or button that was used is gone afterwards, so the new title takes
  // the focus and a screen reader hears where it is.
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const focusTitle = (): void => headingRef.current?.focus({ preventScroll: true });
  const isAnotherCommit = useLocation({ select: ({ state }) => state.isAnotherCommit === true });
  useEffect(() => {
    if (isAnotherCommit && document.activeElement === document.body) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [isAnotherCommit]);
  const panelRef = useRef<HTMLElement | null>(null);
  const { planting } = bloom;
  const shownSpot = useRef({ ...spot, mode, planting });
  useEffect(() => {
    const before = shownSpot.current;
    if (
      before.place === spot.place &&
      before.file === spot.file &&
      before.gone === spot.gone &&
      before.mode === mode
    ) {
      return;
    }
    shownSpot.current = { ...spot, mode, planting };
    // The menu that planted this garden anew is still there, and keeps the focus.
    if (before.planting !== planting && before.mode === mode && spot.place.parent === null) return;
    // An answer or the list stays where it is while the picture beside it changes.
    if (mode === before.mode && (mode === 'ask' || mode === 'files')) return;
    if (panelRef.current !== null) panelRef.current.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [spot, mode, planting]);

  function openFirst(event: FormEvent): void {
    event.preventDefault();
    const now = findFiles(bloom, text);
    const [first] = now.files;
    const [folder] = now.folders;
    if (first !== undefined) actions.openFile(first);
    else if (folder !== undefined) actions.openFolder(folder.path);
  }

  const isFile = mode === 'garden' && (file !== null || gone !== null);
  const trailSteps = trailOf(spot);
  const onlyBack = trailSteps.length === 1 ? trailSteps[0] : undefined;
  const folder = file === null ? origin.replace(/^\w+:/, '') : null;
  const reachPanel =
    openReach === null ? null : (
      <ReachPanel
        key={origin}
        bloom={bloom}
        paint={paint}
        folder={isComparison ? null : folder}
        isComparison={isComparison}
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
  function returnToPlace(destination: Place): void {
    if (mode === 'files') headingRef.current?.focus({ preventScroll: true });
    go({ place: destination, file: null });
  }
  const trailRow =
    onlyBack !== undefined ? (
      <button
        type="button"
        className={`bloom-link ${isFile ? '' : '-mb-4 self-start'}`}
        onClick={() => {
          setText('');
          returnToPlace(onlyBack.place);
        }}
      >
        Back to {onlyBack.name ? <span translate="no">{onlyBack.text}</span> : onlyBack.text}
      </button>
    ) : trailSteps.length > 1 ? (
      <nav aria-label="Trail" className={`bloom-trail ${isFile ? '' : '-mb-4'}`}>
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
                className="bloom-link"
                onClick={() => {
                  setText('');
                  returnToPlace(step.place);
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
  const menus = mode === 'garden' && !isFile && openReach === null && (
    <PictureMenus
      bloom={bloom}
      isRoot={place.parent === null}
      coloring={coloring}
      isComparing={isWaiting || read !== null}
      onPlant={(next) =>
        visit(
          {
            node: undefined,
            line: undefined,
            scope: undefined,
            trace: undefined,
            plant: next === 'folder' ? undefined : next,
          },
          {},
        )
      }
      onColor={(next) =>
        void navigate({
          to: '.',
          search: (previous: WorkspaceSearch) => ({
            ...previous,
            colorBy: next === 'flower' ? undefined : next,
            classes: next === 'flower' ? undefined : previous.classes,
          }),
          replace: true,
          state: true,
        })
      }
    />
  );
  const typeChoice = coloring !== 'flower' && (
    <TypeChoice
      bloom={bloom}
      types={types}
      onPick={(type) =>
        void navigate({
          to: '.',
          search: (previous: WorkspaceSearch) => ({
            ...previous,
            // A link can name types without colours; `All types` must not change those.
            colorBy: coloring,
            classes: type ?? undefined,
          }),
          replace: true,
          state: true,
        })
      }
    />
  );
  // In the list, an open file shows among its imports also while a filter is on.
  const foundNow = mode === 'files' && file !== null ? null : foundFiles;
  // The buttons that say which types are lit are beside a garden or a flower, not beside a file.
  const typesNow = mode === 'garden' && file === null && openReach === null ? ofTypes : null;
  // What changed stays lit in every view, until a file or its reach says more.
  const changedNow = file === null && openReach === null ? changedFiles : null;
  const shownPlace = foundNow !== null ? place : (lit?.place ?? looked ?? place);
  // What can be done with the commit stays together, on one line.
  const backToDefault = (
    <BackToDefault view={view} address={address} mode={mode === 'summary' ? 'summary' : 'graph'} />
  );
  const title = (
    <BloomTitle
      bloom={bloom}
      place={place}
      file={file}
      gone={gone}
      paint={paint}
      headingRef={headingRef}
      lead={
        mode === 'garden' &&
        openReach === null &&
        !isWaiting &&
        changes !== undefined &&
        read !== null && (
          <ChangesLead place={place} view={view} changes={changes} pull={pull} read={read} />
        )
      }
      revision={
        <div className="revision">
          <RevisionLine
            view={view}
            isOpen={choosing === 'open'}
            onToggle={choosing === 'open' ? closeChoice : () => openChoice('open')}
            buttonRef={revisionRef}
          />
          {compare !== undefined && backToDefault}
          <CompareLine
            view={view}
            address={address}
            compare={compare}
            isOpen={choosing === 'compare'}
            onToggle={choosing === 'compare' ? closeChoice : () => openChoice('compare')}
            buttonRef={compareRef}
          />
          {compare === undefined && backToDefault}
        </div>
      }
      commits={fileCommits}
      change={
        gone !== null && changes !== undefined
          ? goneWords(changes)
          : changeOfFile(read, file, changes)
      }
    />
  );
  const choice =
    choosing === null ? null : (
      <RevisionChoice
        key={choosing}
        view={view}
        address={address}
        purpose={choosing}
        compare={compare}
        onClose={closeChoice}
      />
    );
  const fallen = useMemo(
    () => (read === null ? NONE_FALLEN : fallenIn(read, shownPlace).map(({ near }) => near)),
    [read, shownPlace],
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
          placeholder={isFile ? 'Find a file…' : 'Find a file or folder…'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (mode !== 'files' || event.key !== 'ArrowDown') return;
            const row = treeRef.current?.querySelector<HTMLElement>('[tabindex="0"]');
            if (!row) return;
            event.preventDefault();
            row.focus();
          }}
        />
        {mode === 'garden' && !isFile && (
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
        place={shownPlace}
        file={foundNow === null && lit === null ? file : null}
        found={foundNow}
        picked={foundNow === null ? (lit?.files ?? changedNow ?? typesNow) : null}
        fallen={fallen}
        spread={foundNow === null && lit === null ? spread : null}
        dye={paint.dye}
        label={
          lit !== null
            ? `${lit.label}: ${litWords(lit)}.`
            : spread === null
              ? `${pictureLabel(spot, bloom)}${
                  read === null || file !== null ? '' : ` ${changesLabel(read, place)}`
                }`
              : spreadLabel(spread, bloom, isComparison ? 'everything that changed' : folder)
        }
        compact={compact}
        areaClassName="bloom-area"
        marked={pointedNow?.on === 'panel' ? pointedNow.file : null}
        onOpenFlower={(garden, flower) => {
          // While something is lit, another flower is only looked into: the panel stays.
          if (lit !== null) setLit({ ...lit, place: bloom.inside(garden, flower) });
          else if (openReach === null || foundNow !== null) actions.openFlower(garden, flower);
          else {
            const inside = bloom.inside(garden, flower);
            showReach({ look: inside, ...(target !== null && { to: target }) });
          }
        }}
        onOpenFile={(next) => {
          // The list may not have it while it is filtered.
          setText('');
          actions.openFile(next);
        }}
        onPointFile={(next) => pointAt(next, 'picture')}
      />
      {menus}
      {(mode === 'ask' || mode === 'summary') && (
        <section aria-label="Lit up" className="bloom-lit" data-on={lit === null ? undefined : ''}>
          <p role="status">
            {lit !== null && (
              <>
                <strong>{lit.label}</strong>: {litWords(lit)}.
              </>
            )}
          </p>
          {lit !== null && (
            <button
              type="button"
              className="bloom-link lit-clear"
              onClick={() => {
                back();
                // This button may be gone afterwards.
                headingRef.current?.focus({ preventScroll: true });
              }}
            >
              {lit.place === lit.widest ? 'Clear' : 'Show all'}
            </button>
          )}
        </section>
      )}
      <main
        id="main"
        ref={panelRef}
        data-rail-scroller={mode === 'ask' ? '' : undefined}
        className="bloom-panel"
        data-file={isFile ? '' : undefined}
        data-list={mode === 'files' ? '' : undefined}
        data-compared={mode === 'garden' && compare !== undefined ? '' : undefined}
        data-wide={mode === 'ask' || mode === 'summary' ? '' : undefined}
        style={isChoosing ? { paddingTop: choosingAt?.top } : undefined}
      >
        {mode === 'files' && (
          <>
            <div className="files-top">
              <h1 ref={headingRef} tabIndex={-1} className="bloom-title">
                Files
              </h1>
              {file !== null ? (
                <>
                  <button type="button" className="bloom-link" onClick={() => readFile(file)}>
                    Read the code
                  </button>
                  <button type="button" className="bloom-link" onClick={() => returnToPlace(place)}>
                    Close file
                  </button>
                </>
              ) : (
                trailRow
              )}
            </div>
            {find}
            {showsCommits && history === undefined && (
              <HistoryWait query={historyQuery} onLeave={focusTitle} />
            )}
            <FileList
              graph={graph}
              bloom={bloom}
              paint={paint}
              changeOf={read?.changeOf ?? null}
              commitsOf={commitsOf}
              file={file}
              folder={file === null && place.parent !== null ? place.folderPath : null}
              query={isQuery(query) ? query.trim() : ''}
              pointed={pointedNow?.on === 'picture' ? pointedNow.file : null}
              isLarge={compact || isFinger}
              openFolders={openFolders}
              setOpenFolders={setOpenFolders}
              treeRef={treeRef}
              onOpenFile={actions.openFile}
              onReadFile={readFile}
              onPointFile={actions.pointAt}
            />
          </>
        )}
        {mode === 'ask' && (
          <div className="bloom-top">
            <h1 ref={headingRef} tabIndex={-1} className="bloom-title">
              Ask <span translate="no">gitg</span>
            </h1>
            {(file !== null || place.parent !== null) && (
              <button type="button" className="bloom-link" onClick={closeAsk}>
                Open{' '}
                <span translate="no">{file === null ? place.name : bloom.files[file]?.label}</span>
              </button>
            )}
          </div>
        )}
        {mode === 'summary' && title}
        {mode === 'summary' && choice}
        {mode === 'summary' && !isChoosing && (
          <BloomSummary
            view={view}
            graph={graph}
            fileName={fileName}
            colorOf={petalColorOf}
            actions={summaryActions}
          />
        )}
        {hasAsked && (
          <div hidden={mode !== 'ask'} className="bloom-ask">
            <Suspense fallback={<p role="status">Loading Ask…</p>}>
              <AskRail
                view={view}
                graph={graph}
                garden={answerGarden}
                selectedNodeId={origin === '' || gone !== null ? null : origin}
                onFocusGraph={({ direction }) => lightUp(direction)}
                onSelectNode={(key) => openNode(key, 'ask')}
                onOpenBlastView={(key) => openNode(key, 'reach')}
              />
            </Suspense>
          </div>
        )}
        {mode === 'garden' && (
          <>
            {!isFile ? (
              <>
                {trailRow}
                {title}
                {!isChoosing && find}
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
            {!isChoosing && compare !== undefined && changes === undefined && (
              <CompareState
                compare={compare}
                error={comparison.isError ? comparison.error : null}
                isTrying={comparison.isFetching}
                onRetry={() => void comparison.refetch()}
              />
            )}
            {isChoosing ? (
              choice
            ) : found !== null ? (
              <FoundPanel
                query={query}
                bloom={bloom}
                found={found}
                paint={paint}
                actions={actions}
                commitsOf={commitsOf}
              />
            ) : file !== null ? (
              <FileSheet
                key={spotKey}
                bloom={bloom}
                file={file}
                line={line}
                view={view}
                address={address}
                paint={paint}
                importTab={line === undefined ? importTab : undefined}
                compared={
                  isWaiting
                    ? { kind: 'pending' }
                    : read?.changeOf.get(file) === 'new'
                      ? { kind: 'new' }
                      : changes !== undefined && read?.changeOf.get(file) === 'edited'
                        ? { kind: 'edited', since: changes.from }
                        : { kind: 'none' }
                }
                reach={reachPanel}
                reachCount={reach?.count ?? 0}
                onReach={(isOpen) => showReach({ isOpen }, true)}
                history={
                  <FileHistory
                    view={view}
                    path={bloom.files[file]?.path ?? ''}
                    file={file}
                    query={historyQuery}
                    history={history}
                    read={readCommits}
                    onLeave={focusTitle}
                  />
                }
                commits={fileCommits}
                onHistory={() => setWantsHistory(true)}
                pointed={pointedNow?.on === 'picture' ? pointedNow.file : null}
                actions={actions}
              />
            ) : gone !== null && changes !== undefined ? (
              <GoneSheet
                key={gone}
                view={view}
                address={address}
                path={gone}
                line={line}
                sha={changes.from}
              />
            ) : reachPanel !== null ? (
              <section aria-label="Blast radius">
                {reachPanel}
                <button
                  type="button"
                  className="bloom-link"
                  onClick={() => showReach({ isOpen: false })}
                >
                  {isComparison ? 'Back to the changes' : 'Back to the files'}
                </button>
              </section>
            ) : isWaiting ? null : changes !== undefined && read !== null ? (
              <ChangesPanel
                key={`${spotKey} ${read.key}`}
                bloom={bloom}
                place={place}
                view={view}
                graph={graph}
                paint={paint}
                actions={actions}
                changes={changes}
                read={read}
                reachCount={place.parent === null && isComparison ? (reach?.count ?? null) : null}
                onOpenReach={() => showReach({})}
                onOpenGone={openGone}
              />
            ) : (
              <PlacePanel
                key={spotKey}
                bloom={bloom}
                place={place}
                view={view}
                paint={paint}
                actions={actions}
                choices={typeChoice}
                commits={shownCommits}
                commitsOf={commitsOf}
                history={
                  coloring !== 'commits' ? null : history === undefined || readCommits === null ? (
                    <HistoryWait query={historyQuery} onLeave={focusTitle} />
                  ) : (
                    <HistoryPanel
                      bloom={bloom}
                      paint={paint}
                      actions={actions}
                      place={place}
                      history={history}
                      read={readCommits}
                    />
                  )
                }
                only={ofTypes}
                reachCount={place.parent === null || reach === null ? null : reach.count}
                onOpenReach={() => showReach({})}
              />
            )}
          </>
        )}
      </main>
      {!isWaiting && (
        <PictureLegend
          bloom={bloom}
          paint={paint}
          place={shownPlace}
          fallen={fallen.length}
          isAlone={mode === 'garden' && !isFile && found === null && openReach === null}
          isCut={history?.isComplete === false}
        />
      )}
    </>
  );
}
