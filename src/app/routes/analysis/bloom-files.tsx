import {
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Bloom, CommitCounts, Paint, PetalChange } from '@/modules/bloom';
import {
  ancestorFolderPaths,
  buildFileTree,
  type FlatTreeRow,
  filterFileTree,
  flattenFileTree,
  type ParsedGraph,
} from '@/modules/graph';
import { count, PetalMark } from './bloom-panel';

/** Rows drawn above and below the ones in sight. */
const SPARE_ROWS = 10;
/** Keep the same inset as the tree padding when moving with the keyboard. */
const TREE_PADDING = 6;
/** Deeper folders stop moving to the right, so their names keep room. */
const MAX_INDENT = 6;
/** Letters typed quicker than this after each other are one name. */
const TYPING_PAUSE = 600;

const NUMBER_FORMAT = new Intl.NumberFormat();

/** Where a row stands among the rows of its folder, which a screen reader says. */
interface Standing {
  /** Index of the row of its folder, or -1 at the top. */
  readonly parent: number;
  readonly position: number;
  readonly siblings: number;
}

function standingsOf(rows: readonly FlatTreeRow[]): readonly Standing[] {
  const open: number[] = [];
  const children = new Map<number, number>();
  const places = rows.map(({ depth }, index) => {
    const parent = depth === 0 ? -1 : (open[depth - 1] ?? -1);
    open[depth] = index;
    const position = (children.get(parent) ?? 0) + 1;
    children.set(parent, position);
    return { parent, position };
  });
  return places.map((place) => ({ ...place, siblings: children.get(place.parent) ?? 1 }));
}

const nameOf = (row: FlatTreeRow): string =>
  row.kind === 'folder' ? row.folder.name : row.file.name;

const rowOfFolder = (path: string): string => `dir:${path}`;

/** How much a file matters, in the words of its tabs. A seed has no ties. */
function tiesOf(bloom: Bloom, file: number): string | null {
  const importers = bloom.importedBy[file]?.length ?? 0;
  if (importers > 0) return `imported by ${NUMBER_FORMAT.format(importers)}`;
  const imports = bloom.imports[file]?.length ?? 0;
  return imports > 0 ? `imports ${NUMBER_FORMAT.format(imports)}` : null;
}

/** How many changed files are below each folder, by its path. */
function changedBelow(
  bloom: Bloom,
  changeOf: ReadonlyMap<number, PetalChange>,
): ReadonlyMap<string, number> {
  const below = new Map<string, number>();
  for (const file of changeOf.keys()) {
    const path = bloom.files[file]?.path ?? '';
    for (const folder of ancestorFolderPaths(path)) {
      below.set(folder, (below.get(folder) ?? 0) + 1);
    }
  }
  return below;
}

/**
 * Every folder and file as a list (Spec #87, ticket #93), tied to the picture:
 * a file opened on one side is open on the other. It follows the tree pattern
 * of the ARIA Authoring Practices, so arrow keys move through it.
 */
export function FileList({
  graph,
  bloom,
  paint,
  changeOf,
  commits,
  file,
  folder,
  query,
  pointed,
  isLarge,
  openFolders,
  setOpenFolders,
  treeRef,
  onOpenFile,
  onReadFile,
  onPointFile,
}: {
  readonly graph: ParsedGraph;
  readonly bloom: Bloom;
  readonly paint: Paint;
  /** What is different from the commit it is compared with; `null` without a comparison. */
  readonly changeOf: ReadonlyMap<number, PetalChange> | null;
  /** How often each file changed, while the colours say so. */
  readonly commits: CommitCounts | null;
  /** The open file. */
  readonly file: number | null;
  /** Path of the folder whose flower is open, without an open file. */
  readonly folder: string | null;
  /** Leaves only files whose path has this text; empty for all of them. */
  readonly query: string;
  /** The file whose petal is under the pointer in the picture. */
  readonly pointed: number | null;
  /** Rows as high as a finger needs. */
  readonly isLarge: boolean;
  /** Kept outside, so the list is as it was after a look at another view. */
  readonly openFolders: ReadonlySet<string>;
  readonly setOpenFolders: Dispatch<SetStateAction<ReadonlySet<string>>>;
  readonly treeRef: RefObject<HTMLDivElement | null>;
  readonly onOpenFile: (file: number) => void;
  readonly onReadFile: (file: number) => void;
  readonly onPointFile: (file: number | null) => void;
}): ReactNode {
  const tree = useMemo(() => buildFileTree(graph), [graph]);
  const isFiltered = query !== '';
  const rows = useMemo(
    () => flattenFileTree(filterFileTree(tree.root, { query }), openFolders, isFiltered),
    [tree, query, openFolders, isFiltered],
  );
  const standings = useMemo(() => standingsOf(rows), [rows]);
  const indexOf = useMemo(() => new Map(rows.map((row, index) => [row.key, index])), [rows]);
  const rowHeight = isLarge ? 44 : 36;

  const openFile = file === null ? undefined : bloom.files[file];
  const openPath = openFile?.path ?? folder;
  const openKey = openFile?.key ?? (folder === null ? null : rowOfFolder(folder));
  /** Folders around the open file, to say where it is while they are closed. */
  const around = useMemo(
    () => new Set(openFile === undefined ? [] : ancestorFolderPaths(openFile.path)),
    [openFile],
  );
  const below = useMemo(
    () => (changeOf === null ? new Map<string, number>() : changedBelow(bloom, changeOf)),
    [bloom, changeOf],
  );

  const [firstRow, setFirstRow] = useState(0);
  const [rowsInSight, setRowsInSight] = useState(20);
  useLayoutEffect(() => {
    const box = treeRef.current;
    if (box === null) return;
    const measure = (): void => setRowsInSight(Math.ceil(box.clientHeight / rowHeight));
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [treeRef, rowHeight]);

  // The one row that Tab reaches. It is always drawn, so scrolling never loses the focus.
  const [activeKey, setActiveKey] = useState<string | null>(openKey);
  const active = indexOf.get(activeKey ?? '') ?? indexOf.get(openKey ?? '') ?? 0;

  const scrollTo = useCallback(
    (index: number, isCentred: boolean): void => {
      const box = treeRef.current;
      if (box === null) return;
      const top = index * rowHeight;
      const bottom = top + rowHeight + 2 * TREE_PADDING;
      const isAbove = top < box.scrollTop;
      if (!isAbove && bottom <= box.scrollTop + box.clientHeight) return;
      if (isCentred) box.scrollTop = (top + bottom - box.clientHeight) / 2;
      else box.scrollTop = isAbove ? top : bottom - box.clientHeight;
      setFirstRow(Math.floor(box.scrollTop / rowHeight));
    },
    [treeRef, rowHeight],
  );

  const focusing = useRef(false);
  // What is opened anywhere else is shown here: its folders open, and its row in sight.
  const revealing = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: moving to another row reveals nothing.
  useLayoutEffect(() => {
    revealing.current = openKey;
    if (openPath === null || openKey === null) return;
    // The row with the focus may not be drawn after the scroll, so the focus goes along.
    if (openKey !== activeKey && treeRef.current?.contains(document.activeElement)) {
      focusing.current = true;
    }
    setActiveKey(openKey);
    setOpenFolders((before) => {
      const missing = ancestorFolderPaths(openPath).filter((path) => !before.has(path));
      return missing.length === 0 ? before : new Set([...before, ...missing]);
    });
  }, [openPath, openKey, setOpenFolders]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `openKey` can need no new rows.
  useLayoutEffect(() => {
    const index = indexOf.get(revealing.current ?? '');
    if (index === undefined) return;
    revealing.current = null;
    scrollTo(index, true);
  }, [indexOf, scrollTo, openKey]);

  // New matches start at the first one, and without a filter the open file is back in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another filter goes to the top.
  useLayoutEffect(() => {
    const index = query === '' ? indexOf.get(openKey ?? '') : undefined;
    if (index !== undefined) scrollTo(index, true);
    else if (treeRef.current !== null) {
      treeRef.current.scrollTop = 0;
      setFirstRow(0);
    }
  }, [query, treeRef]);

  // A folder near the end of the box comes up, so that what is in it can be seen.
  const opening = useRef<string | null>(null);
  useLayoutEffect(() => {
    const index = indexOf.get(opening.current ?? '');
    opening.current = null;
    const row = index === undefined ? undefined : rows[index];
    if (index === undefined || row?.kind !== 'folder' || !row.isOpen) return;
    const inside = row.folder.folders.length + row.folder.files.length;
    scrollTo(index + Math.min(inside, Math.floor(rowsInSight / 2)), false);
  }, [indexOf, rows, rowsInSight, scrollTo]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the row to focus is drawn by then.
  useLayoutEffect(() => {
    if (!focusing.current) return;
    focusing.current = false;
    treeRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  }, [activeKey, active, rows, treeRef]);

  function moveTo(index: number): void {
    const next = Math.max(0, Math.min(rows.length - 1, index));
    const row = rows[next];
    if (row === undefined || next === active) return;
    focusing.current = true;
    setActiveKey(row.key);
    scrollTo(next, false);
  }
  function setFolders(paths: readonly string[], isOpen: boolean): void {
    if (isFiltered) return;
    setOpenFolders((before) => {
      const next = new Set(before);
      for (const path of paths) {
        if (isOpen) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  }
  function activateRow(row: FlatTreeRow): void {
    setActiveKey(row.key);
    if (row.kind === 'folder') {
      if (isFiltered) return;
      opening.current = row.key;
      setFolders([row.folder.path], !row.isOpen);
      return;
    }
    const next = bloom.fileByKey(row.file.key);
    if (next !== undefined && next !== file) onOpenFile(next);
  }

  const typed = useRef({ text: '', at: 0 });
  function moveToName(letter: string): void {
    const { text, at } = typed.current;
    const isNew = performance.now() - at > TYPING_PAUSE;
    const next = (isNew ? '' : text) + letter.toLowerCase();
    typed.current = { text: next, at: performance.now() };
    // One letter goes on to the next name; more letters can still mean this one.
    for (let step = next.length === 1 ? 1 : 0; step < rows.length; step += 1) {
      const index = (active + step) % rows.length;
      const row = rows[index];
      if (row === undefined || !nameOf(row).toLowerCase().startsWith(next)) continue;
      moveTo(index);
      return;
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    const row = rows[active];
    if (row === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    const isFolder = row.kind === 'folder';
    const parent = standings[active]?.parent ?? -1;
    const page = Math.max(1, rowsInSight - 2);
    const moves: Readonly<Record<string, () => void>> = {
      ArrowDown: () => moveTo(active + 1),
      ArrowUp: () => moveTo(active - 1),
      PageDown: () => moveTo(active + page),
      PageUp: () => moveTo(active - page),
      Home: () => moveTo(0),
      End: () => moveTo(rows.length - 1),
      ArrowRight: () => {
        if (!isFolder) return;
        if (row.isOpen) moveTo(active + 1);
        else activateRow(row);
      },
      ArrowLeft: () => {
        if (isFolder && row.isOpen && !isFiltered) activateRow(row);
        else if (parent >= 0) moveTo(parent);
      },
      Enter: () => {
        if (file !== null && row.key === openFile?.key) onReadFile(file);
        else activateRow(row);
      },
      ' ': () => activateRow(row),
      '*': () =>
        setFolders(
          rows.flatMap((other, index) =>
            other.kind === 'folder' && standings[index]?.parent === parent
              ? [other.folder.path]
              : [],
          ),
          true,
        ),
    };
    const move = Object.hasOwn(moves, event.key) ? moves[event.key] : undefined;
    if (move !== undefined) {
      typed.current = { text: '', at: 0 };
      move();
    } else if (event.key.length === 1 && event.key !== '/') moveToName(event.key);
    else return;
    event.preventDefault();
  }

  const from = Math.max(0, firstRow - SPARE_ROWS);
  const to = Math.min(rows.length, firstRow + rowsInSight + SPARE_ROWS);
  const drawn = Array.from({ length: Math.max(0, to - from) }, (_, offset) => from + offset);
  if (active < from) drawn.unshift(active);
  else if (active >= to && active < rows.length) drawn.push(active);

  const folders = tree.allFolderPaths;
  const isAllOpen = useMemo(
    () => folders.length > 0 && folders.every((path) => openFolders.has(path)),
    [folders, openFolders],
  );
  const files = useMemo(
    () => (isFiltered ? rows.filter(({ kind }) => kind === 'file').length : tree.totalFiles),
    [isFiltered, rows, tree.totalFiles],
  );
  return (
    <div className="files">
      <div className="files-line">
        <p role="status">
          {!isFiltered
            ? `${count(files, 'file')} in ${count(folders.length, 'folder')}`
            : files === 0
              ? 'No file or folder matches.'
              : count(files, 'file matches', 'files match')}
        </p>
        {!isFiltered && folders.length > 0 && (
          <button
            type="button"
            className="bloom-link"
            onClick={() => setFolders(folders, !isAllOpen)}
          >
            {isAllOpen ? 'Close all folders' : 'Open all folders'}
          </button>
        )}
      </div>
      <p role="status" className="sr-only">
        {openFile !== undefined && `${openFile.path} is open.`}
      </p>
      <div
        ref={treeRef}
        role="tree"
        aria-label="Files and folders"
        className="files-tree"
        style={{ padding: TREE_PADDING }}
        hidden={rows.length === 0}
        onScroll={(event) => setFirstRow(Math.floor(event.currentTarget.scrollTop / rowHeight))}
      >
        <div role="none" style={{ height: rows.length * rowHeight }}>
          {drawn.map((index) => {
            const row = rows[index];
            const standing = standings[index];
            if (row === undefined || standing === undefined) return null;
            const at = row.kind === 'file' ? bloom.fileByKey(row.file.key) : undefined;
            const isOpenFile = at !== undefined && at === file;
            const isAround = row.kind === 'folder' && !row.isOpen && around.has(row.folder.path);
            const change = at === undefined ? undefined : changeOf?.get(at);
            const ties = at === undefined ? null : tiesOf(bloom, at);
            const changed =
              row.kind === 'folder' && !isFiltered ? (below.get(row.folder.path) ?? 0) : 0;
            return (
              <div
                key={row.key}
                role="treeitem"
                tabIndex={index === active ? 0 : -1}
                aria-level={row.depth + 1}
                aria-posinset={standing.position}
                aria-setsize={standing.siblings}
                aria-expanded={!isFiltered && row.kind === 'folder' ? row.isOpen : undefined}
                aria-selected={row.kind === 'file' ? isOpenFile : undefined}
                title={row.kind === 'folder' ? row.folder.path : row.file.path}
                className="files-row"
                data-pointed={at !== undefined && at === pointed ? '' : undefined}
                style={{
                  top: index * rowHeight,
                  height: rowHeight,
                  paddingLeft: `calc(10px + ${Math.min(row.depth, MAX_INDENT)} * var(--files-indent))`,
                }}
                onClick={() => activateRow(row)}
                onKeyDown={onKeyDown}
                onDoubleClick={() => isOpenFile && onReadFile(at)}
                onFocus={() => {
                  setActiveKey(row.key);
                  onPointFile(at ?? null);
                }}
                onBlur={() => onPointFile(null)}
                onPointerEnter={() => onPointFile(at ?? null)}
                onPointerLeave={() => onPointFile(null)}
              >
                {at === undefined ? (
                  <span
                    aria-hidden="true"
                    className="files-arrow"
                    data-open={row.kind === 'folder' && row.isOpen ? '' : undefined}
                  />
                ) : (
                  <PetalMark bloom={bloom} file={at} paint={paint} />
                )}
                <span translate="no" className="files-name">
                  {nameOf(row)}
                </span>
                {isAround && <span className="files-here">open file inside</span>}
                <span className="bloom-row-value">
                  {change !== undefined ? (
                    <strong>{change}</strong>
                  ) : row.kind === 'folder' ? (
                    <>
                      {changed > 0 && <strong>{NUMBER_FORMAT.format(changed)} changed</strong>}
                      {changed > 0 && ' of '}
                      {NUMBER_FORMAT.format(row.visibleCount)}
                      <span className="sr-only">{row.visibleCount === 1 ? ' file' : ' files'}</span>
                    </>
                  ) : commits !== null && at !== undefined ? (
                    count(commits.countOf(at), 'commit')
                  ) : ties === null ? (
                    // The round seed at the start of the row shows it.
                    <span className="sr-only">no imports</span>
                  ) : (
                    <span className="files-ties">{ties}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
