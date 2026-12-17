import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderOpen,
  LocateFixed,
  Route,
  Search,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ancestorFolderPaths,
  type BlastRadiusAnalysis,
  communityColor,
  countAffectedByFolder,
  type FileTreeModel,
  filterFileTree,
  flattenFileTree,
  type GraphScope,
} from '@/modules/graph';
import { useThemeStore } from '@/modules/theme';

const ROW_HEIGHT = 36;
const OVERSCAN_ROWS = 12;

function initialOpenFolders(tree: FileTreeModel, selectedPath: string | undefined): Set<string> {
  const open = new Set<string>(selectedPath ? ancestorFolderPaths(selectedPath) : []);
  // Expand top-level folders by default so the repository layout is immediately legible.
  for (const folder of tree.root.folders) {
    open.add(folder.path);
  }
  return open;
}

export interface FileTreeProps {
  readonly tree: FileTreeModel;
  readonly selectedNodeId: string | null;
  readonly selectedPath: string | undefined;
  readonly directIncoming: ReadonlySet<string>;
  readonly directOutgoing: ReadonlySet<string>;
  readonly scope: GraphScope;
  readonly blastAnalysis: BlastRadiusAnalysis | null;
  readonly tracedTargetId: string | null;
  readonly activeCommunities: ReadonlySet<number> | null;
  readonly revealTick: number;
  readonly onSelectFile: (nodeId: string) => void;
  readonly onTraceFile: (nodeId: string) => void;
  readonly onHoverFile: (nodeId: string | null) => void;
}

export function FileTree({
  tree,
  selectedNodeId,
  selectedPath,
  directIncoming,
  directOutgoing,
  scope,
  blastAnalysis,
  tracedTargetId,
  activeCommunities,
  revealTick,
  onSelectFile,
  onTraceFile,
  onHoverFile,
}: FileTreeProps): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const [openFolders, setOpenFolders] = useState<Set<string>>(() =>
    initialOpenFolders(tree, selectedPath),
  );
  const [filter, setFilter] = useState('');
  const [affectedOnly, setAffectedOnly] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(480);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const depths = blastAnalysis?.depths ?? null;
  const affectedTotal =
    blastAnalysis !== null
      ? Math.max(0, blastAnalysis.depths.size - blastAnalysis.seedIds.size)
      : 0;

  const selectedAncestors = useMemo(
    () =>
      new Set(
        selectedNodeId?.startsWith('file:') && selectedPath !== undefined
          ? ancestorFolderPaths(selectedPath)
          : [],
      ),
    [selectedNodeId, selectedPath],
  );

  const affectedByFolder = useMemo(
    () => (scope === 'impact' && depths !== null ? countAffectedByFolder(tree.root, depths) : null),
    [scope, depths, tree.root],
  );

  useEffect(() => {
    if (scope !== 'impact' && affectedOnly) setAffectedOnly(false);
  }, [scope, affectedOnly]);

  // Reset default expanded folders when switching repositories/analyses.
  useEffect(() => {
    setOpenFolders(initialOpenFolders(tree, undefined));
  }, [tree]);

  // Auto-expand ancestor folders whenever selection changes.
  useEffect(() => {
    if (selectedPath === undefined || selectedPath.length === 0) return;
    const ancestors = ancestorFolderPaths(selectedPath);
    if (ancestors.length === 0) return;
    setOpenFolders((prev) => {
      let changed = false;
      for (const dir of ancestors) {
        if (!prev.has(dir)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set(prev);
      for (const dir of ancestors) next.add(dir);
      return next;
    });
  }, [selectedPath]);

  const trimmed = filter.trim();
  const filteredTree = useMemo(
    () =>
      filterFileTree(tree.root, {
        query: trimmed,
        blastRadiusOnly: affectedOnly && depths !== null,
        depths: depths ?? undefined,
      }),
    [tree.root, trimmed, affectedOnly, depths],
  );

  const forceExpandAll = trimmed.length > 0 || affectedOnly;
  const rows = useMemo(
    () => flattenFileTree(filteredTree, openFolders, forceExpandAll),
    [filteredTree, openFolders, forceExpandAll],
  );

  // Measure viewport height for virtualized windowing.
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null) return undefined;
    const measure = (): void => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const scrollToSelected = useCallback((): void => {
    const el = scrollRef.current;
    if (el === null || selectedNodeId === null) return;
    const idx = rows.findIndex((row) => row.kind === 'file' && row.file.key === selectedNodeId);
    if (idx < 0) return;
    const targetTop = idx * ROW_HEIGHT;
    const targetBottom = targetTop + ROW_HEIGHT;
    if (targetTop < el.scrollTop || targetBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, targetTop - el.clientHeight / 2 + ROW_HEIGHT / 2);
      setScrollTop(el.scrollTop);
    }
  }, [rows, selectedNodeId]);

  useEffect(() => {
    if (revealTick === 0) return;
    if (selectedPath !== undefined && selectedPath.length > 0) {
      const ancestors = ancestorFolderPaths(selectedPath);
      setOpenFolders((prev) => {
        const next = new Set(prev);
        for (const dir of ancestors) next.add(dir);
        return next;
      });
    }
    const frame = requestAnimationFrame(scrollToSelected);
    return () => cancelAnimationFrame(frame);
  }, [revealTick, selectedPath, scrollToSelected]);

  const allExpanded =
    tree.allFolderPaths.length > 0 && tree.allFolderPaths.every((path) => openFolders.has(path));

  const toggleFolder = (folderPath: string): void => {
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const toggleAll = (): void => {
    if (allExpanded) {
      setOpenFolders(new Set());
    } else {
      setOpenFolders(new Set(tree.allFolderPaths));
    }
  };

  const revealSelected = (): void => {
    if (selectedPath !== undefined && selectedPath.length > 0) {
      const ancestors = ancestorFolderPaths(selectedPath);
      setOpenFolders((prev) => {
        const next = new Set(prev);
        for (const dir of ancestors) next.add(dir);
        return next;
      });
    }
    requestAnimationFrame(scrollToSelected);
  };

  const totalHeight = rows.length * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS);
  const endIndex = Math.min(
    rows.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN_ROWS,
  );
  const visibleRows = rows.slice(startIndex, endIndex);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--wb-panel)] text-[var(--wb-ink)]">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--wb-line)] px-3">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <span translate="no" className="truncate font-mono text-sm">
            {tree.rootLabel}
          </span>
          <span className="shrink-0 rounded-[5px] bg-[var(--wb-surface)] px-1.5 py-0.5 text-sm font-medium text-[var(--wb-muted)] tabular-nums">
            {tree.totalFiles.toLocaleString()}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="Locate selected file in tree"
            title="Locate selected file"
            disabled={selectedNodeId === null}
            onClick={revealSelected}
            className="grid size-8 place-items-center rounded-[7px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <LocateFixed aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            aria-label={allExpanded ? 'Collapse all folders' : 'Expand all folders'}
            title={allExpanded ? 'Collapse all folders' : 'Expand all folders'}
            disabled={tree.allFolderPaths.length === 0}
            onClick={toggleAll}
            className="grid size-8 place-items-center rounded-[7px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {allExpanded ? (
              <ChevronsDownUp aria-hidden="true" className="size-4" />
            ) : (
              <ChevronsUpDown aria-hidden="true" className="size-4" />
            )}
          </button>
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--wb-line)] p-2.5">
        <div className="flex h-9 items-center gap-2 rounded-[8px] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 focus-within:border-[var(--wb-accent)]">
          <Search aria-hidden="true" className="size-4 shrink-0 text-[var(--wb-muted)]" />
          <input
            name="file-tree-filter"
            type="search"
            aria-label="Filter file tree"
            placeholder="Filter files…"
            value={filter}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setFilter(event.target.value);
              if (scrollRef.current !== null) {
                scrollRef.current.scrollTop = 0;
                setScrollTop(0);
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--wb-ink)] outline-none placeholder:text-[var(--wb-muted)]"
          />
          {filter.length > 0 && (
            <button
              type="button"
              aria-label="Clear tree filter"
              onClick={() => setFilter('')}
              className="grid size-6 place-items-center rounded-[5px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
        {scope === 'impact' && affectedTotal > 0 && (
          <label className="flex cursor-pointer select-none items-center gap-2 px-0.5 text-sm font-medium text-[var(--wb-edge-in)]">
            <input
              type="checkbox"
              checked={affectedOnly}
              onChange={(event) => setAffectedOnly(event.target.checked)}
              className="size-4 accent-[var(--wb-edge-in)]"
            />
            <span>Blast radius only ({affectedTotal.toLocaleString()})</span>
          </label>
        )}
      </div>

      <nav
        ref={scrollRef}
        aria-label="Repository files"
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1 [scrollbar-width:thin] [scrollbar-color:var(--scroll-thumb)_transparent]"
      >
        {rows.length === 0 ? (
          <p className="px-3.5 py-4 text-sm text-[var(--wb-muted)]">
            {trimmed.length > 0 ? `No files match “${trimmed}”.` : 'No indexed files in this view.'}
          </p>
        ) : (
          <div className="relative w-full" style={{ height: `${totalHeight}px` }}>
            {visibleRows.map((row, offset) => {
              const index = startIndex + offset;
              const top = index * ROW_HEIGHT;

              if (row.kind === 'folder') {
                const { folder, isOpen, visibleCount } = row;
                const containsSelected = selectedAncestors.has(folder.path);
                const affectedCount = affectedByFolder?.get(folder.path) ?? 0;

                return (
                  <div
                    key={row.key}
                    style={{ top: `${top}px`, height: `${ROW_HEIGHT}px` }}
                    className="absolute inset-x-0 flex items-center"
                  >
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      style={{ paddingLeft: `${10 + row.depth * 14}px` }}
                      onClick={() => toggleFolder(folder.path)}
                      title={folder.path}
                      className="flex h-full w-full items-center gap-1.5 pr-3 text-left text-sm text-[var(--wb-ink)] transition-[background-color] duration-[120ms] hover:bg-[var(--wb-surface)]"
                    >
                      <ChevronRight
                        aria-hidden="true"
                        className={`size-3.5 shrink-0 text-[var(--wb-muted)] transition-[transform] duration-[140ms] ease-[var(--ease)] ${
                          isOpen ? 'rotate-90' : ''
                        }`}
                      />
                      {isOpen ? (
                        <FolderOpen
                          aria-hidden="true"
                          className="size-4 shrink-0 text-[var(--wb-muted)]"
                        />
                      ) : (
                        <Folder
                          aria-hidden="true"
                          className="size-4 shrink-0 text-[var(--wb-muted)]"
                        />
                      )}
                      <span
                        translate="no"
                        className={`min-w-0 flex-1 truncate ${
                          containsSelected && !isOpen ? 'font-semibold text-[var(--wb-accent)]' : ''
                        }`}
                      >
                        {folder.name}
                      </span>
                      {affectedCount > 0 ? (
                        <span
                          title={`${affectedCount} affected in blast radius`}
                          className="shrink-0 rounded-[5px] bg-[var(--wb-edge-in-soft)] px-1.5 py-0.5 text-sm font-semibold text-[var(--wb-edge-in)] tabular-nums"
                        >
                          {affectedCount}
                        </span>
                      ) : (
                        <span className="shrink-0 text-sm text-[var(--wb-muted)] tabular-nums">
                          {visibleCount}
                        </span>
                      )}
                    </button>
                  </div>
                );
              }

              const { file } = row;
              const isSelected = file.key === selectedNodeId;
              const isTraced = file.key === tracedTargetId;
              const hop = depths?.get(file.key);
              const isDownstream = !isSelected && hop !== undefined && hop >= 1;
              const isDirectIn = !isSelected && directIncoming.has(file.key);
              const isDirectOut = !isSelected && directOutgoing.has(file.key);
              const isCommunityHidden =
                activeCommunities !== null &&
                !isSelected &&
                (file.community === undefined || !activeCommunities.has(file.community));
              const dotColor = communityColor(file.community, theme);

              return (
                <div
                  key={row.key}
                  style={{ top: `${top}px`, height: `${ROW_HEIGHT}px` }}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'mouse') onHoverFile(file.key);
                  }}
                  onPointerLeave={() => onHoverFile(null)}
                  className={`absolute inset-x-0 flex items-center transition-[background-color,opacity] duration-[120ms] ${
                    isSelected
                      ? 'bg-[var(--wb-accent-soft)]'
                      : isTraced
                        ? 'bg-[var(--wb-edge-trace-soft)]'
                        : 'hover:bg-[var(--wb-surface)]'
                  } ${isCommunityHidden ? 'opacity-45' : ''}`}
                >
                  {isSelected && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-1 left-0 w-0.5 rounded-r bg-[var(--wb-accent)]"
                    />
                  )}
                  <button
                    type="button"
                    style={{ paddingLeft: `${24 + row.depth * 14}px` }}
                    aria-current={isSelected ? 'location' : undefined}
                    onClick={() => onSelectFile(file.key)}
                    title={file.path}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 text-left text-sm"
                  >
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span
                      translate="no"
                      className={`min-w-0 flex-1 truncate ${
                        isSelected ? 'font-semibold text-[var(--wb-ink)]' : 'text-[var(--wb-ink)]'
                      }`}
                    >
                      {file.name}
                    </span>
                    {isSelected ? (
                      <span className="shrink-0 text-sm font-semibold text-[var(--wb-accent)]">
                        selected
                      </span>
                    ) : scope === 'impact' && isDownstream ? (
                      <span className="shrink-0 rounded-[4px] bg-[var(--wb-edge-in-soft)] px-1.5 text-sm font-semibold text-[var(--wb-edge-in)] tabular-nums">
                        {hop}h
                      </span>
                    ) : isDirectIn ? (
                      <span
                        title="Directly imports selected file"
                        className="shrink-0 rounded-[4px] bg-[var(--wb-edge-in-soft)] px-1.5 text-sm font-semibold text-[var(--wb-edge-in)]"
                      >
                        in
                      </span>
                    ) : isDirectOut ? (
                      <span
                        title="Imported by selected file"
                        className="shrink-0 rounded-[4px] bg-[var(--wb-edge-out-soft)] px-1.5 text-sm font-semibold text-[var(--wb-edge-out)]"
                      >
                        dep
                      </span>
                    ) : (
                      <span className="shrink-0 text-sm text-[var(--wb-muted)] tabular-nums">
                        {file.degree}
                      </span>
                    )}
                  </button>
                  {isDownstream && (
                    <button
                      type="button"
                      aria-label={`Trace path from ${file.name}`}
                      title={
                        hop === 1
                          ? 'Trace direct link to selected file'
                          : `Trace ${hop}-hop path to selected file`
                      }
                      onClick={() => onTraceFile(file.key)}
                      className={`mr-1.5 grid size-7 shrink-0 place-items-center rounded-[6px] transition-[background-color,color] duration-[120ms] ${
                        isTraced
                          ? 'bg-[var(--wb-edge-trace-soft)] text-[var(--wb-edge-trace)]'
                          : 'text-[var(--wb-muted)] hover:bg-[var(--wb-edge-trace-soft)] hover:text-[var(--wb-edge-trace)]'
                      }`}
                    >
                      <Route aria-hidden="true" className="size-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </nav>
    </div>
  );
}
