import {
  BookOpen,
  ChevronRight,
  PanelLeft,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  COMMUNITY_COLORS_BY_THEME,
  COMPLEXITY_COLOR_STOPS,
  type CommunityAreaStat,
  communityColor,
  DIRECTIONAL_COLORS,
  type FileClassChipAction,
  fileClassChipState,
  GRAPH_FILE_CLASS_LABELS,
  GRAPH_FILE_CLASSES,
  type GraphColorBy,
  type GraphFileClass,
  type GraphFilter,
  type GraphNodeKind,
  type GraphOverlay,
  type GraphScope,
  type GraphSizeBy,
  type ImpactLayoutMode,
  isDefaultFileClasses,
  isDefaultNodeKinds,
  type ParsedGraph,
  searchGraphNodes,
  toggleFileClass,
  toggleNodeKind,
} from '@/modules/graph';
import { useThemeStore } from '@/modules/theme';

const KIND_LABELS: Record<string, string> = {
  file: 'Files',
  package: 'Packages',
  folder: 'Folders',
};

const TRACK_CLASS = 'inline-flex flex-wrap items-center gap-1';

function segmentClass(active: boolean): string {
  return active
    ? 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center rounded-[7px] border border-[var(--wb-line-strong)] bg-[var(--wb-accent-soft)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100'
    : 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center rounded-[7px] border border-[var(--wb-line)] px-2.5 text-sm text-[var(--wb-muted)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)] active:scale-[0.97] motion-reduce:active:scale-100';
}

const ACTION_BUTTON_CLASS =
  'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel-alt)] active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45';

const SEARCH_LISTBOX_ID = 'graph-search-results';
const MAX_COMMUNITY_CHIPS = 24;

const FILE_CLASS_HINTS: Record<FileClassChipAction, (label: string) => string> = {
  only: (label) => `All file classes shown. Show only ${label} files`,
  hide: (label) => `Hide ${label} files`,
  show: (label) => `Show ${label} files too`,
  all: () => 'Show every file class again',
};

function searchOptionId(index: number): string {
  return `${SEARCH_LISTBOX_ID}-${index}`;
}

export interface GraphToolbarProps {
  readonly graph: ParsedGraph;
  readonly filter: GraphFilter;
  readonly overlay: GraphOverlay;

  readonly treeOpen: boolean;
  readonly showTreeToggle: boolean;
  readonly scope: GraphScope;
  readonly impactLayout: ImpactLayoutMode;
  readonly affectedCount: number;

  readonly areas: readonly CommunityAreaStat[];
  readonly activeCommunities: ReadonlySet<number> | null;
  readonly lockedCommunity: number | undefined;
  readonly onToggleTree: () => void;

  readonly onExitScope: () => void;
  readonly onImpactLayoutChange: (layout: ImpactLayoutMode) => void;
  readonly onToggleCommunity: (community: number) => void;
  readonly onResetCommunities: () => void;
  readonly onFilterChange: (filter: GraphFilter) => void;
  readonly onOverlayChange: (overlay: GraphOverlay) => void;
  readonly onResetFilters: () => void;
  readonly onSearchJump: (nodeId: string) => void;
}

export function GraphToolbar({
  graph,
  filter,
  overlay,
  treeOpen,
  showTreeToggle,
  scope,
  impactLayout,
  affectedCount,
  areas,
  activeCommunities,
  lockedCommunity,
  onToggleTree,
  onExitScope,
  onImpactLayoutChange,
  onToggleCommunity,
  onResetCommunities,
  onFilterChange,
  onOverlayChange,
  onResetFilters,
  onSearchJump,
}: GraphToolbarProps): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [panel, setPanel] = useState<'filters' | 'legend' | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [communityLimit, setCommunityLimit] = useState(MAX_COMMUNITY_CHIPS);
  const panelRef = useRef<HTMLElement | null>(null);
  const filtersButtonRef = useRef<HTMLButtonElement | null>(null);
  const legendButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    void areas;
    setCommunityLimit(MAX_COMMUNITY_CHIPS);
  }, [areas]);

  const filterCount =
    Number(!isDefaultNodeKinds(filter.nodeKinds)) +
    Number(!isDefaultFileClasses(filter.fileClasses)) +
    Number(activeCommunities !== null);
  const hasAnyFilterChange =
    filterCount > 0 || overlay.colorBy !== 'community' || overlay.sizeBy !== 'imports';
  const legendOpen = panel === 'legend';

  const results = useMemo(() => searchGraphNodes(graph, query, filter, 12), [graph, query, filter]);
  const hasQuery = query.trim().length > 0;
  const listOpen = searchFocused && hasQuery && results.length > 0;
  const activeIndex = results.length === 0 ? 0 : Math.min(highlightedIndex, results.length - 1);

  const jumpTo = (nodeId: string): void => {
    setQuery('');
    setHighlightedIndex(0);
    document.getElementById('graph-search')?.blur();
    onSearchJump(nodeId);
  };

  useEffect(() => {
    if (panel === null) return undefined;
    const trigger = panel === 'filters' ? filtersButtonRef : legendButtonRef;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (panelRef.current?.contains(target) || trigger.current?.contains(target)) return;
      setPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPanel(null);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [panel]);

  useEffect(() => {
    if (!listOpen) return;
    const list = document.getElementById(SEARCH_LISTBOX_ID);
    const option = document.getElementById(searchOptionId(activeIndex));
    if (list === null || option === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [listOpen, activeIndex]);

  const communitySwatches = COMMUNITY_COLORS_BY_THEME[theme].slice(0, 5);
  const complexitySwatches = COMPLEXITY_COLOR_STOPS[theme];
  const dirColors = DIRECTIONAL_COLORS[theme];

  return (
    <section aria-label="Graph controls" className="wb-tools">
      {showTreeToggle && (
        <button
          type="button"
          aria-label={treeOpen ? 'Hide file tree' : 'Show file tree'}
          title={treeOpen ? 'Hide file tree ([)' : 'Show file tree ([)'}
          aria-pressed={treeOpen}
          onClick={onToggleTree}
          className={`${ACTION_BUTTON_CLASS} ${
            treeOpen ? 'border-[var(--wb-accent)] bg-[var(--wb-accent-soft)]' : ''
          }`}
        >
          <PanelLeft aria-hidden="true" className="size-4" />
          <span className="hidden md:inline">Files</span>
        </button>
      )}

      <div className="relative min-w-0 flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--wb-muted)]"
        />
        <label className="sr-only" htmlFor="graph-search">
          Search files, packages and folders
        </label>
        <input
          id="graph-search"
          name="graph-search"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={listOpen}
          aria-controls={listOpen ? SEARCH_LISTBOX_ID : undefined}
          aria-activedescendant={listOpen ? searchOptionId(activeIndex) : undefined}
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="Find a file…"
          onFocus={() => {
            setSearchFocused(true);
            setPanel(null);
          }}
          onBlur={() => setSearchFocused(false)}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlightedIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && results.length > 0) {
              event.preventDefault();
              setHighlightedIndex((activeIndex + 1) % results.length);
              return;
            }
            if (event.key === 'ArrowUp' && results.length > 0) {
              event.preventDefault();
              setHighlightedIndex((activeIndex - 1 + results.length) % results.length);
              return;
            }
            if (event.key === 'Escape' && hasQuery) {
              event.preventDefault();
              event.stopPropagation();
              setQuery('');
              setHighlightedIndex(0);
              return;
            }
            if (event.key === 'Enter') {
              const picked = results[activeIndex] ?? results[0];
              if (picked !== undefined) jumpTo(picked.key);
            }
          }}
          className="min-h-11 sm:min-h-9 w-full rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] pr-11 sm:pr-8 pl-9 text-sm text-[var(--wb-ink)] placeholder:text-[var(--wb-muted)] focus:border-[var(--wb-accent)]"
        />
        {hasQuery ? (
          <button
            type="button"
            aria-label="Clear search"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery('');
              setHighlightedIndex(0);
            }}
            className="absolute top-1/2 right-0 sm:right-2 grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-6 -translate-y-1/2 place-items-center rounded-[5px] text-[var(--wb-muted)] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded-[4px] border border-[var(--wb-line-strong)] px-1.5 font-mono text-sm leading-tight text-[var(--wb-muted)] sm:inline-block">
            /
          </kbd>
        )}
        {searchFocused && hasQuery && results.length === 0 && (
          <p
            role="status"
            className="absolute inset-x-0 top-full z-30 mt-1 min-w-[min(16rem,calc(100vw-1.5rem))] rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] px-4 py-3 text-sm text-[var(--wb-muted)] shadow-[var(--shadow)]"
          >
            No matching nodes in this view
          </p>
        )}
        {listOpen && (
          <div
            id={SEARCH_LISTBOX_ID}
            role="listbox"
            aria-label="Search results"
            className="wb-scroll absolute inset-x-0 top-full z-30 mt-1 max-h-72 min-w-[min(18rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-1 shadow-[var(--shadow)]"
          >
            {results.map((node, index) => {
              const dotColor = communityColor(node.attributes.community, theme);
              return (
                <button
                  key={node.key}
                  id={searchOptionId(index)}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === activeIndex}
                  aria-label={`Fly to ${node.attributes.label}, ${node.attributes.path}`}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => jumpTo(node.key)}
                  translate="no"
                  className={`flex min-h-11 sm:min-h-9 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left transition-[background-color] duration-[120ms] ease-[var(--ease)] ${
                    index === activeIndex
                      ? 'bg-[var(--wb-accent-soft)]'
                      : 'hover:bg-[var(--wb-accent-soft)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: dotColor }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-[var(--wb-ink)]">
                      {node.attributes.label}
                    </span>
                    <span className="block truncate text-sm text-[var(--wb-muted)]">
                      {node.attributes.path || node.attributes.kind}
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-[var(--wb-muted)]"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>

      <button
        title="Filters"
        aria-label={filterCount ? `Filters (${filterCount} active)` : 'Filters'}
        ref={filtersButtonRef}
        type="button"
        aria-expanded={panel === 'filters'}
        aria-controls={panel === 'filters' ? 'graph-filters' : undefined}
        onClick={() => setPanel(panel === 'filters' ? null : 'filters')}
        className={`${ACTION_BUTTON_CLASS} ${
          panel === 'filters' ? 'border-[var(--wb-accent)]' : ''
        }`}
      >
        <SlidersHorizontal aria-hidden="true" className="size-4" />
        <span className="max-sm:sr-only">Filters</span>
        {filterCount > 0 && (
          <span className="rounded-full bg-[var(--wb-accent-soft)] px-1.5 text-sm font-semibold text-[var(--wb-accent)] tabular-nums">
            {filterCount}
          </span>
        )}
      </button>

      {scope === 'impact' && (
        <fieldset
          aria-label="Blast radius layout"
          className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] p-0.5"
        >
          <button
            type="button"
            aria-pressed={impactLayout === 'map'}
            title="Keep overview graph positions"
            onClick={() => onImpactLayoutChange('map')}
            className={`min-h-11 sm:min-h-0 sm:h-7 rounded-[6px] px-2.5 text-sm font-medium transition-[background-color,color] duration-[140ms] ${
              impactLayout === 'map'
                ? 'bg-[var(--wb-accent-soft)] text-[var(--wb-accent)]'
                : 'text-[var(--wb-muted)] hover:text-[var(--wb-ink)]'
            }`}
          >
            Overview
          </button>
          <button
            type="button"
            aria-pressed={impactLayout === 'layers'}
            title="Arrange left-to-right by import depth"
            onClick={() => onImpactLayoutChange('layers')}
            className={`min-h-11 sm:min-h-0 sm:h-7 rounded-[6px] px-2.5 text-sm font-medium transition-[background-color,color] duration-[140ms] ${
              impactLayout === 'layers'
                ? 'bg-[var(--wb-accent-soft)] text-[var(--wb-accent)]'
                : 'text-[var(--wb-muted)] hover:text-[var(--wb-ink)]'
            }`}
          >
            Layers
          </button>
        </fieldset>
      )}

      {scope !== 'all' && (
        <button
          type="button"
          onClick={onExitScope}
          aria-label={
            scope === 'impact'
              ? `Exit blast radius, ${affectedCount.toLocaleString()} affected`
              : 'Exit neighbors'
          }
          className="wb-exit inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--wb-accent)]/50 bg-[var(--wb-accent-soft)] px-2.5 text-sm font-medium text-[var(--wb-accent)] transition-[opacity] hover:opacity-85"
        >
          <span>
            {scope === 'impact' ? `${affectedCount.toLocaleString()} affected` : 'Neighbors'}
          </span>
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}

      {panel === 'filters' && (
        <section
          ref={panelRef}
          id="graph-filters"
          aria-label="Graph filters"
          className="wb-scroll absolute inset-x-3 top-full z-30 mt-2 grid max-h-[min(28rem,calc(100dvh-10rem))] gap-4 overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-4 shadow-[var(--shadow)] sm:right-auto sm:left-4 sm:w-[29rem]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--wb-line)] pb-2.5">
            <span className="text-sm font-semibold text-[var(--wb-ink)]">Filters</span>
            <button
              type="button"
              disabled={!hasAnyFilterChange}
              onClick={() => {
                setCommunityLimit(MAX_COMMUNITY_CHIPS);
                onResetFilters();
              }}
              className="inline-flex min-h-11 sm:min-h-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-sm font-medium text-[var(--wb-accent)] transition-[background-color,opacity] duration-[140ms] hover:bg-[var(--wb-accent-soft)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <RotateCcw aria-hidden="true" className="size-3.5" />
              <span>Reset all</span>
            </button>
          </div>

          <fieldset aria-label="Node types" className="flex flex-wrap gap-1.5">
            <legend className="mb-1.5 text-sm font-semibold">Node types</legend>
            {(['file', 'package', 'folder'] as const).map((kind: GraphNodeKind) => {
              const active = filter.nodeKinds.has(kind);
              const onlyActive = active && filter.nodeKinds.size === 1;
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={active}
                  disabled={onlyActive}
                  title={onlyActive ? 'At least one node type stays on' : undefined}
                  onClick={() => onFilterChange(toggleNodeKind(filter, kind))}
                  className={`${segmentClass(active)} disabled:cursor-not-allowed`}
                >
                  {KIND_LABELS[kind] ?? kind}
                </button>
              );
            })}
          </fieldset>

          <fieldset aria-label="File classes" className="flex flex-wrap gap-1.5">
            <legend className="mb-1.5 text-sm font-semibold">File classes</legend>
            {GRAPH_FILE_CLASSES.map((fileClass: GraphFileClass) => {
              const chip = fileClassChipState(filter, fileClass);
              const label = GRAPH_FILE_CLASS_LABELS[fileClass];
              return (
                <button
                  key={fileClass}
                  type="button"
                  aria-pressed={chip.pressed}
                  title={FILE_CLASS_HINTS[chip.action](label)}
                  onClick={() => onFilterChange(toggleFileClass(filter, fileClass))}
                  className={segmentClass(chip.pressed)}
                >
                  {label}
                </button>
              );
            })}
          </fieldset>

          {areas.length > 1 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">Communities</span>
                {activeCommunities !== null && (
                  <button
                    type="button"
                    onClick={onResetCommunities}
                    className="inline-flex min-h-11 sm:min-h-0 items-center px-1 text-sm font-medium text-[var(--wb-accent)] hover:underline"
                  >
                    Show all
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {areas.slice(0, communityLimit).map((area) => {
                  const active =
                    activeCommunities === null || activeCommunities.has(area.community);
                  const locked = lockedCommunity === area.community;
                  const color = communityColor(area.community, theme);
                  return (
                    <button
                      key={area.community}
                      type="button"
                      aria-pressed={active}
                      disabled={locked && active}
                      title={
                        locked && active
                          ? `${area.label} contains the selected node`
                          : active
                            ? `Hide ${area.label}`
                            : `Show ${area.label}`
                      }
                      onClick={() => onToggleCommunity(area.community)}
                      className={`${segmentClass(active)} gap-1.5 disabled:opacity-75`}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: color }}
                      />
                      <span translate="no">{area.label}</span>
                      <span className="text-[var(--wb-muted)] tabular-nums">{area.fileCount}</span>
                    </button>
                  );
                })}
                {areas.length > communityLimit && (
                  <button
                    type="button"
                    onClick={() => setCommunityLimit((limit) => limit + MAX_COMMUNITY_CHIPS)}
                    className="inline-flex min-h-11 sm:min-h-8 items-center rounded-[7px] border border-[var(--wb-line)] px-2.5 text-sm font-medium text-[var(--wb-accent)] hover:bg-[var(--wb-surface)]"
                  >
                    Show {Math.min(MAX_COMMUNITY_CHIPS, areas.length - communityLimit)} more
                    communities
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <span className="whitespace-nowrap text-sm font-medium text-[var(--wb-muted)]">
              Color by
            </span>
            <div className={TRACK_CLASS}>
              <button
                type="button"
                aria-pressed={overlay.colorBy === 'community'}
                aria-label="Color by community"
                onClick={() =>
                  onOverlayChange({ ...overlay, colorBy: 'community' satisfies GraphColorBy })
                }
                className={segmentClass(overlay.colorBy === 'community')}
              >
                Community
              </button>
              <button
                type="button"
                aria-pressed={overlay.colorBy === 'complexity'}
                aria-label="Color by complexity"
                onClick={() =>
                  onOverlayChange({ ...overlay, colorBy: 'complexity' satisfies GraphColorBy })
                }
                className={segmentClass(overlay.colorBy === 'complexity')}
              >
                Complexity
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="whitespace-nowrap text-sm font-medium text-[var(--wb-muted)]">
              Size by
            </span>
            <div className={TRACK_CLASS}>
              <button
                type="button"
                aria-pressed={overlay.sizeBy === 'imports'}
                aria-label="Size by imports"
                onClick={() =>
                  onOverlayChange({ ...overlay, sizeBy: 'imports' satisfies GraphSizeBy })
                }
                className={segmentClass(overlay.sizeBy === 'imports')}
              >
                Imports
              </button>
              <button
                type="button"
                aria-pressed={overlay.sizeBy === 'complexity'}
                aria-label="Size by complexity"
                onClick={() =>
                  onOverlayChange({ ...overlay, sizeBy: 'complexity' satisfies GraphSizeBy })
                }
                className={segmentClass(overlay.sizeBy === 'complexity')}
              >
                Complexity
              </button>
            </div>
          </div>
        </section>
      )}

      <button
        title="Legend"
        ref={legendButtonRef}
        type="button"
        aria-expanded={legendOpen}
        aria-controls={legendOpen ? 'graph-legend' : undefined}
        onClick={() => setPanel(legendOpen ? null : 'legend')}
        className={`${ACTION_BUTTON_CLASS} ${legendOpen ? 'border-[var(--wb-accent)]' : ''}`}
      >
        <BookOpen aria-hidden="true" className="size-4" />
        <span className="sr-only">Legend</span>
      </button>

      {legendOpen && (
        <section
          ref={panelRef}
          id="graph-legend"
          aria-label="Graph legend"
          className="wb-scroll origin-top-right absolute top-full right-3 z-30 mt-1.5 w-[320px] max-h-[min(26rem,calc(100dvh-10rem))] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-3.5 text-sm text-[var(--wb-ink)] shadow-[var(--shadow)]"
        >
          <p className="font-semibold">Directional dependencies</p>
          <ul className="mt-1.5 space-y-1 text-[var(--wb-muted)]">
            <li className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-1 w-3.5 rounded-full"
                style={{ backgroundColor: dirColors.out }}
              />
              <span>
                <strong className="font-medium text-[var(--wb-ink)]">Imports</strong> — outgoing
                from focused node
              </span>
            </li>
            <li className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-1 w-3.5 rounded-full"
                style={{ backgroundColor: dirColors.in }}
              />
              <span>
                <strong className="font-medium text-[var(--wb-ink)]">Imported by</strong> — incoming
                dependents
              </span>
            </li>
            <li className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-1 w-3.5 rounded-full"
                style={{ backgroundColor: dirColors.tracePrimary }}
              />
              <span>
                <strong className="font-medium text-[var(--wb-ink)]">Traced chain</strong> — active
                shortest path
              </span>
            </li>
            <li className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-1 w-3.5 rounded-full"
                style={{ backgroundColor: dirColors.traceAlt }}
              />
              <span>
                <strong className="font-medium text-[var(--wb-ink)]">Alternate path</strong> — other
                equal-length paths
              </span>
            </li>
          </ul>

          <p className="mt-3 font-semibold">Node color</p>
          {overlay.colorBy === 'community' ? (
            <p className="mt-1 flex items-center gap-2 text-[var(--wb-muted)]">
              <span className="flex shrink-0 gap-1" aria-hidden="true">
                {communitySwatches.map((color) => (
                  <span
                    key={color}
                    className="inline-block size-3 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              Each community contains closely connected files.
            </p>
          ) : (
            <p className="mt-1 flex items-center gap-2 text-[var(--wb-muted)]">
              <span className="flex shrink-0 gap-1" aria-hidden="true">
                {complexitySwatches.map((color) => (
                  <span
                    key={color}
                    className="inline-block size-3 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              Complexity score, low to high; grey files are unmeasured.
            </p>
          )}
          <p className="mt-3 font-semibold">Node size</p>
          <p className="mt-1 text-[var(--wb-muted)]">
            {overlay.sizeBy === 'imports'
              ? 'Total imports (incoming and outgoing); folders and packages keep a fixed size.'
              : 'Complexity score; files without a score use import count.'}
          </p>
          <p className="mt-3 font-semibold">Edges</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--wb-muted)]">
            <li>Imports: one file imports another file</li>
            <li>Package dependency: one package depends on another</li>
            <li>
              Contains: a repository, package, or folder contains its child items (when Folders is
              on)
            </li>
          </ul>
        </section>
      )}
    </section>
  );
}
