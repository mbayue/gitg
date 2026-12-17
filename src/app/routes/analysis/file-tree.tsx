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
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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

const DESKTOP_ROW_HEIGHT = 36;
const MOBILE_ROW_HEIGHT = 44;
const OVERSCAN_ROWS = 12;
const MAX_INDENT_DEPTH = 8;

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
  const [compact, setCompact] = useState<boolean>(
    () =>
      typeof window !== 'undefined' && window.matchMedia?.('(max-width: 639px)').matches === true,
  );
  const [scrollAttempt, setScrollAttempt] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevTreeRef = useRef(tree);
  const lastRevealTickRef = useRef(0);
  const pendingScrollRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(max-width: 639px)');
    const onChange = (): void => setCompact(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const rowHeight = compact ? MOBILE_ROW_HEIGHT : DESKTOP_ROW_HEIGHT;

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

  const resetScroll = useCallback((): void => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
  }, []);

  // Reset default expanded folders only when the repository tree changes.
  useEffect(() => {
    if (prevTreeRef.current === tree) return;
    prevTreeRef.current = tree;
    setOpenFolders(initialOpenFolders(tree, selectedPath));
    resetScroll();
  }, [tree, selectedPath, resetScroll]);

  const expandSelectedAncestors = useCallback((): void => {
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

  // Auto-expand ancestor folders whenever selection changes.
  useEffect(() => {
    expandSelectedAncestors();
  }, [expandSelectedAncestors]);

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

  const scrollToSelected = useCallback((): boolean => {
    const el = scrollRef.current;
    if (el === null || selectedNodeId === null) return true;
    const idx = rows.findIndex((row) => row.kind === 'file' && row.file.key === selectedNodeId);
    if (idx < 0) return forceExpandAll;
    const targetTop = idx * rowHeight;
    const targetBottom = targetTop + rowHeight;
    if (targetTop < el.scrollTop || targetBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, targetTop - el.clientHeight / 2 + rowHeight / 2);
      setScrollTop(el.scrollTop);
    }
    return true;
  }, [rows, selectedNodeId, rowHeight, forceExpandAll]);

  useEffect(() => {
    if (revealTick <= lastRevealTickRef.current) return;
    lastRevealTickRef.current = revealTick;
    expandSelectedAncestors();
    pendingScrollRef.current = true;
    setScrollAttempt((attempt) => attempt + 1);
  }, [revealTick, expandSelectedAncestors]);

  useEffect(() => {
    if (scrollAttempt === 0 || !pendingScrollRef.current) return undefined;
    const frame = requestAnimationFrame(() => {
      if (scrollToSelected()) pendingScrollRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollAttempt, scrollToSelected]);

  const allExpanded = useMemo(
    () =>
      tree.allFolderPaths.length > 0 && tree.allFolderPaths.every((path) => openFolders.has(path)),
    [tree.allFolderPaths, openFolders],
  );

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
    resetScroll();
  };

  const revealSelected = (): void => {
    expandSelectedAncestors();
    pendingScrollRef.current = true;
    setScrollAttempt((attempt) => attempt + 1);
  };

  const onTreeItemKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    folder?: { readonly path: string; readonly isOpen: boolean },
  ): void => {
    const container = scrollRef.current;
    if (container === null) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
      const idx = items.indexOf(event.currentTarget);
      const next = items[event.key === 'ArrowDown' ? idx + 1 : idx - 1];
      if (next !== undefined) {
        event.preventDefault();
        next.focus();
      }
      return;
    }
    if (folder !== undefined && event.key === 'ArrowRight' && !folder.isOpen) {
      event.preventDefault();
      toggleFolder(folder.path);
    } else if (folder !== undefined && event.key === 'ArrowLeft' && folder.isOpen) {
      event.preventDefault();
      toggleFolder(folder.path);
    }
  };

  const totalHeight = rows.length * rowHeight;
  const maxScrollTop = Math.max(0, totalHeight - viewportHeight);
  const effectiveScrollTop = Math.min(scrollTop, maxScrollTop);
  const startIndex = Math.max(0, Math.floor(effectiveScrollTop / rowHeight) - OVERSCAN_ROWS);
  const endIndex = Math.min(
    rows.length,
    Math.ceil((effectiveScrollTop + viewportHeight) / rowHeight) + OVERSCAN_ROWS,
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
            className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-8 place-items-center rounded-[7px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <LocateFixed aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            aria-label={allExpanded ? 'Collapse all folders' : 'Expand all folders'}
            title={allExpanded ? 'Collapse all folders' : 'Expand all folders'}
            disabled={tree.allFolderPaths.length === 0}
            onClick={toggleAll}
            className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-8 place-items-center rounded-[7px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)] disabled:cursor-not-allowed disabled:opacity-40"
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
        <div className="flex min-h-11 sm:min-h-0 sm:h-9 items-center gap-2 rounded-[8px] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 focus-within:border-[var(--wb-accent)] focus-within:outline-2 focus-within:outline-[var(--wb-accent)] focus-within:outline-offset-2">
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
              resetScroll();
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--wb-ink)] outline-none placeholder:text-[var(--wb-muted)]"
          />
          {filter.length > 0 && (
            <button
              type="button"
              aria-label="Clear tree filter"
              onClick={() => {
                setFilter('');
                resetScroll();
              }}
              className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-6 place-items-center rounded-[5px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
        {scope === 'impact' && affectedTotal > 0 && (
          <label className="flex min-h-11 sm:min-h-0 cursor-pointer select-none items-center gap-2 px-0.5 text-sm font-medium text-[var(--wb-edge-in)]">
            <input
              type="checkbox"
              checked={affectedOnly}
              onChange={(event) => {
                setAffectedOnly(event.target.checked);
                resetScroll();
              }}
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
          <div
            role="tree"
            aria-label="Repository files"
            className="relative w-full"
            style={{ height: `${totalHeight}px` }}
          >
            {visibleRows.map((row, offset) => {
              const index = startIndex + offset;
              const top = index * rowHeight;
              const indentDepth = Math.min(row.depth, MAX_INDENT_DEPTH);

              if (row.kind === 'folder') {
                const { folder, isOpen, visibleCount } = row;
                const containsSelected = selectedAncestors.has(folder.path);
                const affectedCount = affectedByFolder?.get(folder.path) ?? 0;

                return (
                  <div
                    key={row.key}
                    style={{ top: `${top}px`, height: `${rowHeight}px` }}
                    className="absolute inset-x-0 flex items-center"
                  >
                    <button
                      type="button"
                      role="treeitem"
                      aria-level={row.depth + 1}
                      aria-expanded={isOpen}
                      style={{ paddingLeft: `${10 + indentDepth * 14}px` }}
                      onClick={() => toggleFolder(folder.path)}
                      onKeyDown={(event) => onTreeItemKeyDown(event, { path: folder.path, isOpen })}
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
                  style={{ top: `${top}px`, height: `${rowHeight}px` }}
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
                    role="treeitem"
                    aria-level={row.depth + 1}
                    aria-selected={isSelected}
                    style={{ paddingLeft: `${24 + indentDepth * 14}px` }}
                    aria-current={isSelected ? 'location' : undefined}
                    onClick={() => onSelectFile(file.key)}
                    onKeyDown={(event) => onTreeItemKeyDown(event)}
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
                      className={`mr-1.5 grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-7 shrink-0 place-items-center rounded-[6px] transition-[background-color,color] duration-[120ms] ${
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
