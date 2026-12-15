import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  COMMUNITY_COLORS_BY_THEME,
  COMPLEXITY_COLOR_STOPS,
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

/**
 * Architectural workbench toolbar: single-line segmented strip on desktop
 * (camera HUD docks on the canvas) and a compact 2-row search + scrollable
 * filter bar on mobile. Anchors `Graph legend` outside the scrollable strip
 * so it never clips, and supports Arrow/Enter/Escape keyboard flows through an
 * ARIA combobox (`aria-activedescendant` names the active result).
 */

const KIND_LABELS: Record<string, string> = {
  file: 'Files',
  package: 'Packages',
  folder: 'Folders',
};

// `gap-0.5` keeps two pressed multi-select toggles (Files + Packages) as
// separate pills instead of one fused block.
const TRACK_CLASS =
  'inline-flex shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] p-0.5';

function segmentClass(active: boolean): string {
  return active
    ? 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center rounded-[7px] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] px-2 xl:px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100'
    : 'inline-flex min-h-11 sm:min-h-8 shrink-0 items-center rounded-[7px] border border-transparent px-2 xl:px-2.5 text-sm text-[var(--wb-muted)] transition-[background-color,border-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)]/65 hover:text-[var(--wb-ink)] active:scale-[0.97] motion-reduce:active:scale-100';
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
  readonly selectedNodeId: string | null;
  readonly showCameraInline?: boolean;
  readonly onFilterChange: (filter: GraphFilter) => void;
  readonly onOverlayChange: (overlay: GraphOverlay) => void;
  readonly onSearchJump: (nodeId: string) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFocusSelection: () => void;
  readonly onFitView: () => void;
  readonly onReset: () => void;
}

export function GraphToolbar({
  graph,
  filter,
  overlay,
  selectedNodeId,
  showCameraInline = true,
  onFilterChange,
  onOverlayChange,
  onSearchJump,
  onZoomIn,
  onZoomOut,
  onFocusSelection,
  onFitView,
  onReset,
}: GraphToolbarProps): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [legendOpen, setLegendOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const legendRef = useRef<HTMLElement | null>(null);
  const legendButtonRef = useRef<HTMLButtonElement | null>(null);

  const results = useMemo(() => searchGraphNodes(graph, query, filter, 8), [graph, query, filter]);
  const hasQuery = query.trim().length > 0;
  const listOpen = hasQuery && results.length > 0;
  const activeIndex = results.length === 0 ? 0 : Math.min(highlightedIndex, results.length - 1);

  const jumpTo = (nodeId: string): void => {
    setQuery('');
    setHighlightedIndex(0);
    onSearchJump(nodeId);
  };

  useEffect(() => {
    if (!legendOpen) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target === null) return;
      if (legendRef.current?.contains(target) || legendButtonRef.current?.contains(target)) return;
      setLegendOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setLegendOpen(false);
      legendButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [legendOpen]);

  useEffect(() => {
    if (!hasQuery) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target !== null && !searchBoxRef.current?.contains(target)) {
        setQuery('');
        setHighlightedIndex(0);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [hasQuery]);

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
      className="relative z-20 shrink-0 border-b border-[var(--wb-line)] bg-[var(--wb-panel)] px-3 py-1.5 text-[var(--wb-ink)] lg:flex lg:flex-wrap lg:items-center lg:gap-1.5 xl:gap-2"
    >
      {/* Search row (+ primary Fit/Reset actions right beside Search on narrow viewports). */}
      <div className="flex items-center gap-1.5 lg:w-[196px] xl:w-[230px] lg:shrink-0">
        <div ref={searchBoxRef} className="relative min-w-0 flex-1">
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
            placeholder="Search files, packages and folders…"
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
            className="min-h-11 sm:min-h-9 w-full rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 text-sm text-[var(--wb-ink)] placeholder:text-[var(--wb-muted)]"
          />
          {hasQuery && results.length === 0 && (
            <p
              role="status"
              className="absolute inset-x-0 top-full z-30 mt-1 min-w-[260px] rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] px-4 py-3 text-sm text-[var(--wb-muted)] shadow-[var(--shadow)]"
            >
              No matching nodes
            </p>
          )}
          {listOpen && (
            <div
              id={SEARCH_LISTBOX_ID}
              role="listbox"
              aria-label="Search results"
              className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 min-w-[260px] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-1 shadow-[var(--shadow)]"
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

        {showCameraInline && (
          <div className="flex shrink-0 items-center gap-1 lg:hidden">
            <button
              type="button"
              aria-label="Fit view"
              onClick={onFitView}
              className={ACTION_BUTTON_CLASS}
            >
              Fit view
            </button>
            <button
              type="button"
              aria-label="Reset view"
              onClick={onReset}
              className={ACTION_BUTTON_CLASS}
            >
              Reset
            </button>
          </div>
        )}
      </div>

      {/* Horizontally scrollable strip on mobile so every filter & camera tool stays 1-row without viewport clipping. */}
      <div className="wb-scroll-strip mt-1.5 flex min-w-0 items-center gap-1.5 xl:gap-2 overflow-x-auto pb-0.5 lg:mt-0 lg:flex-1 lg:flex-wrap lg:overflow-visible lg:pb-0">
        <fieldset aria-label="Node types" className={TRACK_CLASS}>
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

        <fieldset aria-label="File classes" className={TRACK_CLASS}>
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

        <div className="flex shrink-0 items-center gap-1.5">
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

        <div className="flex shrink-0 items-center gap-1.5">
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

        <button
          ref={legendButtonRef}
          type="button"
          aria-expanded={legendOpen}
          aria-controls="graph-legend"
          onClick={() => setLegendOpen((open) => !open)}
          className={ACTION_BUTTON_CLASS}
        >
          Legend
        </button>

        {showCameraInline && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label="Zoom in"
              onClick={onZoomIn}
              className={ACTION_BUTTON_CLASS}
            >
              +
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={onZoomOut}
              className={ACTION_BUTTON_CLASS}
            >
              −
            </button>
            <button
              type="button"
              aria-label="Focus selection"
              disabled={selectedNodeId === null}
              onClick={onFocusSelection}
              className={ACTION_BUTTON_CLASS}
            >
              Focus selection
            </button>
          </div>
        )}
      </div>

      {/* Anchored outside the scrollable strip so desktop and mobile never clip the popover. */}
      {legendOpen && (
        <section
          ref={legendRef}
          id="graph-legend"
          aria-label="Graph legend"
          className="origin-top-right absolute top-full right-3 z-30 mt-1.5 w-[300px] max-w-[calc(100vw-24px)] rounded-[var(--radius-md)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] p-3.5 text-sm text-[var(--wb-ink)] shadow-[var(--shadow)] transition-[opacity,transform] duration-[140ms] ease-[var(--ease)] starting:scale-95 starting:opacity-0 motion-reduce:transition-none motion-reduce:starting:scale-100 motion-reduce:starting:opacity-100"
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
