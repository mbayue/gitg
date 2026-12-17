import { Search, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  COMMUNITY_COLORS_BY_THEME,
  COMPLEXITY_COLOR_STOPS,
  DEFAULT_NODE_KINDS,
  type FileClassChipAction,
  fileClassChipState,
  GRAPH_FILE_CLASS_LABELS,
  GRAPH_FILE_CLASSES,
  type GraphColorBy,
  type GraphFileClass,
  type GraphFilter,
  type GraphNodeKind,
  type GraphOverlay,
  type GraphSizeBy,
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

// `gap-0.5` keeps two pressed multi-select toggles (Files + Packages) as
// separate pills instead of one fused block.
const TRACK_CLASS = 'inline-flex flex-wrap items-center gap-1';

function segmentClass(active: boolean): string {
  return active
    ? 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center rounded-[7px] border border-[var(--wb-line-strong)] bg-[var(--wb-accent-soft)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100'
    : 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center rounded-[7px] border border-[var(--wb-line)] px-2.5 text-sm text-[var(--wb-muted)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)] active:scale-[0.97] motion-reduce:active:scale-100';
}

const ACTION_BUTTON_CLASS =
  'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-50';

const SEARCH_LISTBOX_ID = 'graph-search-results';

/**
 * Chip hints for `fileClassChipState`: an empty class set shows every class,
 * so in that state every chip is pressed and a click narrows to one class.
 */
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
  readonly visibleCount: number;
  readonly onFilterChange: (filter: GraphFilter) => void;
  readonly onOverlayChange: (overlay: GraphOverlay) => void;
  readonly onSearchJump: (nodeId: string) => void;
}

export function GraphToolbar({
  graph,
  filter,
  overlay,
  visibleCount,
  onFilterChange,
  onOverlayChange,
  onSearchJump,
}: GraphToolbarProps): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [panel, setPanel] = useState<'filters' | 'legend' | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const filtersButtonRef = useRef<HTMLButtonElement | null>(null);
  const legendButtonRef = useRef<HTMLButtonElement | null>(null);
  const filterCount =
    Number(
      filter.nodeKinds.size !== DEFAULT_NODE_KINDS.length ||
        DEFAULT_NODE_KINDS.some((kind) => !filter.nodeKinds.has(kind)),
    ) + Number(filter.fileClasses.size > 0);
  const legendOpen = panel === 'legend';

  const results = useMemo(() => searchGraphNodes(graph, query, filter, 8), [graph, query, filter]);
  const hasQuery = query.trim().length > 0;
  const listOpen = searchFocused && hasQuery && results.length > 0;
  const activeIndex = results.length === 0 ? 0 : Math.min(highlightedIndex, results.length - 1);

  const jumpTo = (nodeId: string): void => {
    setQuery('');
    setHighlightedIndex(0);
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

  // Keep the keyboard-active option visible inside the scrolling listbox. Only
  // the listbox scrolls: the full-viewport workspace around it must never move.
  useEffect(() => {
    if (!listOpen) return;
    const list = document.getElementById(SEARCH_LISTBOX_ID);
    const option = document.getElementById(searchOptionId(activeIndex));
    if (list === null || option === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [listOpen, activeIndex]);

  const communitySwatches = COMMUNITY_COLORS_BY_THEME[theme].slice(0, 4);
  const complexitySwatches = COMPLEXITY_COLOR_STOPS[theme];

  return (
    <section
      aria-label="Graph controls"
      className="relative z-20 flex shrink-0 items-center gap-2 border-b border-[var(--wb-line)] bg-[var(--wb-panel)] px-3 py-2 text-[var(--wb-ink)] sm:gap-3 sm:px-4"
    >
      <div className="relative min-w-0 flex-1 sm:max-w-80">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--wb-muted)]"
        />
        <label className="sr-only" htmlFor="graph-search">
          Search files, packages and folders
        </label>
        {/* ARIA combobox: focus stays in the input while Arrow keys move the
              active option, which `aria-activedescendant` names for screen readers. */}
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
          placeholder="Search graph…"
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
          className="min-h-11 sm:min-h-9 w-full rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] pr-2 pl-9 text-sm text-[var(--wb-ink)] placeholder:text-[var(--wb-muted)]"
        />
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
            className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 min-w-[min(16rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-1 shadow-[var(--shadow)]"
          >
            {results.map((node, index) => (
              <div
                key={node.key}
                id={searchOptionId(index)}
                role="option"
                tabIndex={-1}
                aria-selected={index === activeIndex}
              >
                {/* The button keeps pointer and e2e access; the option carries
                      its name ("Fly to …") for `aria-activedescendant`. */}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Fly to ${node.attributes.label}, ${node.attributes.path}`}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => jumpTo(node.key)}
                  translate="no"
                  className={`flex min-h-11 sm:min-h-9 w-full flex-col items-start justify-center rounded-[var(--radius-sm)] px-3 py-1.5 text-left transition-[background-color] duration-[140ms] ease-[var(--ease)] ${
                    index === activeIndex
                      ? 'bg-[var(--wb-accent-soft)]'
                      : 'hover:bg-[var(--wb-accent-soft)]'
                  }`}
                >
                  <span className="w-full truncate text-sm font-medium text-[var(--wb-ink)]">
                    {node.attributes.label}
                  </span>
                  <span className="w-full truncate text-sm text-[var(--wb-muted)]">
                    {node.attributes.path || node.attributes.kind}
                  </span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        ref={filtersButtonRef}
        type="button"
        aria-expanded={panel === 'filters'}
        aria-controls={panel === 'filters' ? 'graph-filters' : undefined}
        onClick={() => setPanel(panel === 'filters' ? null : 'filters')}
        className={ACTION_BUTTON_CLASS}
      >
        <SlidersHorizontal aria-hidden="true" className="mr-1.5 size-4" />
        Filters
        {filterCount > 0 && (
          <span className="ml-1.5 rounded-full bg-[var(--wb-accent-soft)] px-1.5 tabular-nums">
            {filterCount}
          </span>
        )}
      </button>
      <span
        className="ml-1 hidden flex-1 text-sm text-[var(--wb-muted)] tabular-nums sm:block"
        role="status"
      >
        {visibleCount.toLocaleString()} {visibleCount === 1 ? 'node' : 'nodes'}
      </span>

      {panel === 'filters' && (
        <section
          ref={panelRef}
          id="graph-filters"
          aria-label="Graph filters"
          className="absolute inset-x-3 top-full z-30 mt-2 grid max-h-[min(23rem,calc(100dvh-10rem))] gap-4 overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-4 shadow-[var(--shadow)] sm:right-auto sm:left-4 sm:w-[28rem]"
        >
          <fieldset aria-label="Node types" className="flex flex-wrap gap-1.5">
            <legend className="mb-1.5 text-sm font-semibold">Node types</legend>
            {(['file', 'package', 'folder'] as const).map((kind: GraphNodeKind) => {
              const active = filter.nodeKinds.has(kind);
              // The last active kind cannot be turned off: an empty graph is never useful.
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
        ref={legendButtonRef}
        type="button"
        aria-expanded={legendOpen}
        aria-controls={legendOpen ? 'graph-legend' : undefined}
        onClick={() => setPanel(legendOpen ? null : 'legend')}
        className={ACTION_BUTTON_CLASS}
      >
        Legend
      </button>

      {legendOpen && (
        <section
          ref={panelRef}
          id="graph-legend"
          aria-label="Graph legend"
          className="origin-top-right absolute top-full right-3 z-30 mt-1.5 w-[300px] max-h-[min(23rem,calc(100dvh-10rem))] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-3.5 text-sm text-[var(--wb-ink)] shadow-[var(--shadow)] transition-[opacity,transform] duration-[140ms] ease-[var(--ease)] starting:scale-95 starting:opacity-0 motion-reduce:transition-none motion-reduce:starting:scale-100 motion-reduce:starting:opacity-100"
        >
          <p className="font-semibold">Node color</p>
          {overlay.colorBy === 'community' ? (
            <p className="mt-1 flex items-center gap-2 text-[var(--wb-muted)]">
              <span className="flex shrink-0 gap-1" aria-hidden="true">
                {communitySwatches.map((color) => (
                  <span
                    key={color}
                    className="inline-block h-3 w-3 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              Community cluster each file belongs to.
            </p>
          ) : (
            <p className="mt-1 flex items-center gap-2 text-[var(--wb-muted)]">
              <span className="flex shrink-0 gap-1" aria-hidden="true">
                {complexitySwatches.map((color) => (
                  <span
                    key={color}
                    className="inline-block h-3 w-3 rounded-full"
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
              ? 'Imports in plus out, bounded; structure nodes stay fixed.'
              : 'Complexity score, bounded; unmeasured files fall back to imports.'}
          </p>
          <p className="mt-3 font-semibold">Edges</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--wb-muted)]">
            <li>imports: a file imports another file</li>
            <li>depends_on: a package dependency</li>
            <li>contains: a folder contains a node (Folders on)</li>
          </ul>
        </section>
      )}
    </section>
  );
}
