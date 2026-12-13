import { type ReactNode, useMemo, useState } from 'react';
import {
  COMMUNITY_COLORS,
  COMPLEXITY_COLOR_STOPS,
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

/**
 * The slim graph toolbar: search-and-jump, node-type and file-class filters,
 * the Complexity `Overlay` switches, a compact Legend popover, and camera
 * navigation. State lives in the workspace (URL search params); this
 * component only renders controls and reports changes.
 */

const KIND_LABELS: Record<string, string> = {
  file: 'Files',
  package: 'Packages',
  folder: 'Folders',
};

const pillClass = (active: boolean): string =>
  active
    ? 'inline-flex min-h-9 items-center rounded-full bg-[var(--accent)] px-3 text-sm font-medium text-[var(--accent-ink)]'
    : 'inline-flex min-h-9 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-sm text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]';

const cameraButtonClass =
  'inline-flex min-h-9 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-sm text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)] disabled:cursor-not-allowed disabled:opacity-50';

export interface GraphToolbarProps {
  readonly graph: ParsedGraph;
  readonly filter: GraphFilter;
  readonly overlay: GraphOverlay;
  readonly selectedNodeId: string | null;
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
  onFilterChange,
  onOverlayChange,
  onSearchJump,
  onZoomIn,
  onZoomOut,
  onFocusSelection,
  onFitView,
  onReset,
}: GraphToolbarProps): ReactNode {
  const [query, setQuery] = useState('');
  const [legendOpen, setLegendOpen] = useState(false);
  const results = useMemo(() => searchGraphNodes(graph, query, filter, 8), [graph, query, filter]);

  const jumpTo = (nodeId: string): void => {
    setQuery('');
    onSearchJump(nodeId);
  };

  return (
    <section
      aria-label="Graph controls"
      className="relative z-20 mb-3 flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)] p-2"
    >
      <div className="relative min-w-[200px] flex-1 sm:max-w-[320px]">
        <label className="sr-only" htmlFor="graph-search">
          Search files and packages
        </label>
        <input
          id="graph-search"
          type="search"
          value={query}
          placeholder="Search files and packages…"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              const first = results[0];
              if (first !== undefined) jumpTo(first.key);
            }
          }}
          className="min-h-11 w-full rounded-full border border-[var(--card-line)] bg-[var(--field)] px-4 text-sm text-[var(--card-ink)]"
        />
        {query.trim().length > 0 && (
          <ul
            aria-label="Search results"
            className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card-solid)] p-1 shadow-[var(--shadow)]"
          >
            {results.length === 0 && (
              <li className="px-3 py-2 text-sm text-[var(--card-muted)]">No matching nodes</li>
            )}
            {results.map((node) => (
              <li key={node.key}>
                <button
                  type="button"
                  aria-label={`Fly to ${node.attributes.label}, ${node.attributes.path}`}
                  onClick={() => jumpTo(node.key)}
                  className="flex min-h-9 w-full flex-col items-start justify-center rounded-[var(--radius-sm)] px-3 py-1 text-left hover:bg-[var(--accent-soft)]"
                >
                  <span className="text-sm text-[var(--card-ink)]">{node.attributes.label}</span>
                  <span className="text-xs text-[var(--card-muted)]">
                    {node.attributes.path || node.attributes.kind}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(['file', 'package', 'folder'] as const).map((kind: GraphNodeKind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={filter.nodeKinds.has(kind)}
            onClick={() => onFilterChange(toggleNodeKind(filter, kind))}
            className={pillClass(filter.nodeKinds.has(kind))}
          >
            {KIND_LABELS[kind] ?? kind}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {GRAPH_FILE_CLASSES.map((fileClass: GraphFileClass) => (
          <button
            key={fileClass}
            type="button"
            aria-pressed={filter.fileClasses.has(fileClass)}
            onClick={() => onFilterChange(toggleFileClass(filter, fileClass))}
            className={pillClass(filter.fileClasses.has(fileClass))}
          >
            {GRAPH_FILE_CLASS_LABELS[fileClass]}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="px-1 text-xs font-medium text-[var(--card-muted)]">Color by</span>
        <button
          type="button"
          aria-pressed={overlay.colorBy === 'community'}
          aria-label="Color by community"
          onClick={() =>
            onOverlayChange({ ...overlay, colorBy: 'community' satisfies GraphColorBy })
          }
          className={pillClass(overlay.colorBy === 'community')}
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
          className={pillClass(overlay.colorBy === 'complexity')}
        >
          Complexity
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="px-1 text-xs font-medium text-[var(--card-muted)]">Size by</span>
        <button
          type="button"
          aria-pressed={overlay.sizeBy === 'imports'}
          aria-label="Size by imports"
          onClick={() => onOverlayChange({ ...overlay, sizeBy: 'imports' satisfies GraphSizeBy })}
          className={pillClass(overlay.sizeBy === 'imports')}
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
          className={pillClass(overlay.sizeBy === 'complexity')}
        >
          Complexity
        </button>
      </div>

      <div className="relative">
        <button
          type="button"
          aria-expanded={legendOpen}
          aria-controls="graph-legend"
          onClick={() => setLegendOpen((open) => !open)}
          className={cameraButtonClass}
        >
          Legend
        </button>
        {legendOpen && (
          <section
            id="graph-legend"
            aria-label="Graph legend"
            className="absolute top-full right-0 z-30 mt-1 w-[280px] max-w-[86vw] rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card-solid)] p-3 text-sm text-[var(--card-ink)] shadow-[var(--shadow)]"
          >
            <p className="font-medium">Node color</p>
            {overlay.colorBy === 'community' ? (
              <p className="mt-1 flex items-center gap-1.5 text-[var(--card-muted)]">
                <span className="flex gap-1" aria-hidden="true">
                  {COMMUNITY_COLORS.slice(0, 3).map((color) => (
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
              <p className="mt-1 flex items-center gap-1.5 text-[var(--card-muted)]">
                <span className="flex gap-1" aria-hidden="true">
                  {COMPLEXITY_COLOR_STOPS.light.map((color) => (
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
            <p className="mt-3 font-medium">Node size</p>
            <p className="mt-1 text-[var(--card-muted)]">
              {overlay.sizeBy === 'imports'
                ? 'Imports in plus out, bounded; structure nodes stay fixed.'
                : 'Complexity score, bounded; unmeasured files fall back to imports.'}
            </p>
            <p className="mt-3 font-medium">Edges</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--card-muted)]">
              <li>imports — a file imports another file</li>
              <li>depends_on — a package dependency</li>
              <li>contains — a folder contains a node (Folders on)</li>
            </ul>
          </section>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-label="Zoom in" onClick={onZoomIn} className={cameraButtonClass}>
          +
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          onClick={onZoomOut}
          className={cameraButtonClass}
        >
          −
        </button>
        <button
          type="button"
          aria-label="Focus selection"
          disabled={selectedNodeId === null}
          onClick={onFocusSelection}
          className={cameraButtonClass}
        >
          Focus selection
        </button>
        <button
          type="button"
          aria-label="Fit view"
          onClick={onFitView}
          className={cameraButtonClass}
        >
          Fit view
        </button>
        <button
          type="button"
          aria-label="Reset view"
          onClick={onReset}
          className={cameraButtonClass}
        >
          Reset
        </button>
      </div>
    </section>
  );
}
