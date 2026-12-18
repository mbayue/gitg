import { describe, expect, it } from 'bun:test';
import type { StoredGraphBody } from '@/api/contracts';
import {
  buildGraphFilter,
  COMPLEXITY_COLOR_STOPS,
  COMPLEXITY_MISSING_COLORS,
  complexityColor,
  complexityRange,
  complexitySize,
  defaultGraphFilter,
  fileClassChipState,
  filterFromSearchParams,
  formatFileClassLabel,
  formatNodeKindLabel,
  isDefaultFileClasses,
  isDefaultNodeKinds,
  isEdgeVisible,
  isNodeVisible,
  nodeSize,
  nodesByKey,
  normalizedComplexity,
  overlayFromSearchParams,
  overlayNodeColor,
  overlayNodeSize,
  parseFileClassesParam,
  parseGraphBody,
  parseNodeKindsParam,
  searchGraphNodes,
  serializeFileClassesParam,
  serializeNodeKindsParam,
  toggleFileClass,
  toggleNodeKind,
} from '@/modules/graph';

type NodeAttrs = StoredGraphBody['graph']['nodes'][number]['attributes'];

function node(
  key: string,
  kind: 'repo' | 'folder' | 'file' | 'package',
  path: string,
  extra: Partial<NodeAttrs> = {},
): StoredGraphBody['graph']['nodes'][number] {
  return { key, attributes: { kind, path, label: path.split('/').pop() ?? path, ...extra } };
}

function metrics(complexityScore: number): NodeAttrs['metrics'] {
  return { path: '', loc: 10, importCount: 1, exportCount: 1, complexityScore };
}

const FIXTURE: StoredGraphBody = {
  analysisId: '11111111-2222-4333-8444-555555555555',
  sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  truncated: false,
  graph: {
    options: {},
    attributes: {},
    nodes: [
      node('repo', 'repo', ''),
      node('pkg-app', 'package', 'apps/web'),
      node('folder-src', 'folder', 'src'),
      node('file-low', 'file', 'src/low.ts', {
        fileClass: 'source',
        community: 0,
        importsIn: 1,
        importsOut: 1,
        metrics: metrics(0),
      }),
      node('file-mid', 'file', 'src/mid.ts', {
        fileClass: 'source',
        community: 0,
        importsIn: 1,
        importsOut: 1,
        metrics: metrics(5),
      }),
      node('file-high', 'file', 'src/high.ts', {
        fileClass: 'test',
        community: 1,
        importsIn: 1,
        importsOut: 1,
        metrics: metrics(10),
      }),
      node('file-unmeasured', 'file', 'docs/guide.md', {
        fileClass: 'doc',
        community: 1,
        importsIn: 0,
        importsOut: 0,
      }),
    ],
    edges: [
      { key: 'e1', source: 'repo', target: 'folder-src', attributes: { type: 'contains' } },
      { key: 'e2', source: 'folder-src', target: 'file-low', attributes: { type: 'contains' } },
      { key: 'e3', source: 'file-low', target: 'file-mid', attributes: { type: 'imports' } },
    ],
  },
};

const graph = parseGraphBody(FIXTURE);
const byKey = nodesByKey(graph.nodes);
const range = complexityRange(graph.nodes);

function mustNode(key: string): StoredGraphBody['graph']['nodes'][number] {
  const found = byKey.get(key);
  if (found === undefined) throw new Error(`missing node ${key}`);
  return found;
}

describe('complexity overlay encoding', () => {
  it('normalizes scores against the graph range and bounds every size', () => {
    expect(range).toEqual({ min: 0, max: 10 });
    expect(normalizedComplexity(mustNode('file-low'), range)).toBe(0);
    expect(normalizedComplexity(mustNode('file-mid'), range)).toBe(0.5);
    expect(normalizedComplexity(mustNode('file-high'), range)).toBe(1);
    expect(complexitySize(mustNode('file-low'), range)).toBe(3.2);
    expect(complexitySize(mustNode('file-high'), range)).toBe(9.5);
    for (const theme of ['light', 'dark'] as const) {
      const stops = COMPLEXITY_COLOR_STOPS[theme];
      expect(complexityColor(mustNode('file-low'), theme, range)).toBe(stops[0] ?? 'missing-low');
      expect(complexityColor(mustNode('file-high'), theme, range)).toBe(stops[2] ?? 'missing-high');
      expect(complexityColor(mustNode('file-mid'), theme, range)).toBe(stops[1] ?? 'missing-mid');
      const low = complexityColor(mustNode('file-low'), theme, range);
      const high = complexityColor(mustNode('file-high'), theme, range);
      expect(low).not.toBe(high);
    }
  });

  it('falls back gracefully when metrics are missing', () => {
    const unmeasured = mustNode('file-unmeasured');
    expect(normalizedComplexity(unmeasured, range)).toBeNull();
    expect(complexityColor(unmeasured, 'light', range)).toBe(COMPLEXITY_MISSING_COLORS.light);
    expect(complexityColor(unmeasured, 'dark', range)).toBe(COMPLEXITY_MISSING_COLORS.dark);
    // Size falls back to the imports-bounded size, never the complexity cap.
    expect(complexitySize(unmeasured, range)).toBe(nodeSize(unmeasured));
    // Structure nodes keep their structural fill and size.
    const pkg = mustNode('pkg-app');
    expect(complexityColor(pkg, 'light', range)).not.toBe(COMPLEXITY_MISSING_COLORS.light);
    expect(complexitySize(pkg, range)).toBe(nodeSize(pkg));
    expect(complexityRange([pkg])).toBeNull();
  });

  it('switches color and size by overlay mode', () => {
    const high = mustNode('file-high');
    expect(
      overlayNodeColor(high, { colorBy: 'community', sizeBy: 'imports' }, 'light', range),
    ).not.toBe(COMPLEXITY_COLOR_STOPS.light[2] ?? 'missing-high');
    expect(
      overlayNodeColor(high, { colorBy: 'complexity', sizeBy: 'imports' }, 'light', range),
    ).toBe(COMPLEXITY_COLOR_STOPS.light[2] ?? 'missing-high');
    expect(overlayNodeSize(high, { colorBy: 'community', sizeBy: 'complexity' }, range)).toBe(9.5);
  });
});

describe('folder, package, and file-class filters', () => {
  it('defaults to file and folder with contains edges and entry + source classes', () => {
    const filter = defaultGraphFilter();
    expect(isNodeVisible(mustNode('folder-src'), filter)).toBe(true);
    expect(isNodeVisible(mustNode('file-low'), filter)).toBe(true);
    expect(isNodeVisible(mustNode('pkg-app'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('file-high'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('file-unmeasured'), filter)).toBe(false);
    const contains = graph.edges.find((edge) => edge.key === 'e2');
    if (contains === undefined) throw new Error('missing edge e2');
    expect(isEdgeVisible(contains, filter, byKey)).toBe(true);
  });

  it('toggles folders and packages cleanly', () => {
    const off = toggleNodeKind(defaultGraphFilter(), 'folder');
    expect(isNodeVisible(mustNode('folder-src'), off)).toBe(false);
    expect(off.edgeTypes.has('contains')).toBe(false);
    const contains = graph.edges.find((edge) => edge.key === 'e2');
    if (contains === undefined) throw new Error('missing edge e2');
    expect(isEdgeVisible(contains, off, byKey)).toBe(false);

    const back = toggleNodeKind(off, 'folder');
    expect(isNodeVisible(mustNode('folder-src'), back)).toBe(true);
    expect(back.edgeTypes.has('contains')).toBe(true);
    expect(isEdgeVisible(contains, back, byKey)).toBe(true);

    const withPackages = toggleNodeKind(back, 'package');
    expect(isNodeVisible(mustNode('pkg-app'), withPackages)).toBe(true);
  });

  it('never turns off the last active node kind', () => {
    const filesOnly = toggleNodeKind(defaultGraphFilter(), 'folder');
    expect([...filesOnly.nodeKinds]).toEqual(['file']);

    const still = toggleNodeKind(filesOnly, 'file');
    expect([...still.nodeKinds]).toEqual(['file']);
    // The URL keeps saying files only instead of falling back to the default.
    expect(serializeNodeKindsParam(still.nodeKinds)).toBe('file');
    expect([...filterFromSearchParams({ kinds: 'file' }).nodeKinds]).toEqual(['file']);
  });

  it('file-class filters narrow files while leaving enabled packages visible', () => {
    const filter = toggleFileClass(
      buildGraphFilter({ kinds: ['file', 'package'], fileClasses: [] }),
      'source',
    );
    expect(isNodeVisible(mustNode('file-low'), filter)).toBe(true);
    expect(isNodeVisible(mustNode('file-high'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('file-unmeasured'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('pkg-app'), filter)).toBe(true);
  });

  it('buildGraphFilter honors explicit kinds and classes', () => {
    const filter = buildGraphFilter({ kinds: ['file', 'folder'], fileClasses: ['test'] });
    expect(isNodeVisible(mustNode('file-high'), filter)).toBe(true);
    expect(isNodeVisible(mustNode('file-low'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('pkg-app'), filter)).toBe(false);
    expect(filter.edgeTypes.has('contains')).toBe(true);
  });

  it('file-class chips reflect default entry + source and cycle cleanly through all classes', () => {
    const initial = defaultGraphFilter();
    expect(fileClassChipState(initial, 'entry')).toEqual({ pressed: true, action: 'hide' });
    expect(fileClassChipState(initial, 'source')).toEqual({ pressed: true, action: 'hide' });
    expect(fileClassChipState(initial, 'test')).toEqual({ pressed: false, action: 'show' });

    const sourceOnly = toggleFileClass(initial, 'entry');
    expect(fileClassChipState(sourceOnly, 'source')).toEqual({ pressed: true, action: 'all' });
    expect(fileClassChipState(sourceOnly, 'test')).toEqual({ pressed: false, action: 'show' });

    const sourceAndTest = toggleFileClass(sourceOnly, 'test');
    expect(fileClassChipState(sourceAndTest, 'test')).toEqual({ pressed: true, action: 'hide' });

    // Removing the last picked class returns to every class, every chip pressed.
    const backToAll = toggleFileClass(sourceOnly, 'source');
    expect(backToAll.fileClasses.size).toBe(0);
    expect(fileClassChipState(backToAll, 'doc').pressed).toBe(true);
    expect(fileClassChipState(backToAll, 'source')).toEqual({ pressed: true, action: 'only' });

    const backToOne = toggleFileClass(backToAll, 'source');
    expect([...backToOne.fileClasses]).toEqual(['source']);
  });
});

describe('searchGraphNodes', () => {
  it('ranks exact and prefix label matches before path substrings, case-insensitively', () => {
    expect(searchGraphNodes(graph, 'LOW.TS').map((n) => n.key)).toEqual(['file-low']);
    expect(searchGraphNodes(graph, 'mid').map((n) => n.key)).toEqual(['file-mid']);
    expect(searchGraphNodes(graph, 'src/guide').map((n) => n.key)).toEqual([]);
    expect(searchGraphNodes(graph, 'docs/guide.md').map((n) => n.key)).toEqual(['file-unmeasured']);
    // A path-segment prefix beats a bare path substring elsewhere.
    const results = searchGraphNodes(graph, 'igh');
    expect(results.map((n) => n.key)).toContain('file-high');
    expect(searchGraphNodes(graph, '').map((n) => n.key)).toEqual([]);
    expect(searchGraphNodes(graph, '   ').map((n) => n.key)).toEqual([]);
  });

  it('respects the active filter and the result limit', () => {
    const sourceOnly = toggleFileClass(defaultGraphFilter(), 'entry');
    expect(searchGraphNodes(graph, 'high.ts', sourceOnly).map((n) => n.key)).toEqual([]);
    expect(searchGraphNodes(graph, 'src', undefined, 2)).toHaveLength(2);
    expect(searchGraphNodes(graph, 'src', undefined, 0)).toEqual([]);
  });

  it('matches packages by path when no filter restricts the search', () => {
    expect(searchGraphNodes(graph, 'web').map((n) => n.key)).toEqual(['pkg-app']);
  });

  it('orders every rank: exact, label prefix, path segment, label and path substrings', () => {
    const ranked = parseGraphBody({
      ...FIXTURE,
      graph: {
        ...FIXTURE.graph,
        nodes: [
          node('path-sub', 'file', 'webapp/x.ts'),
          node('label-sub', 'file', 'src/myapp.ts'),
          node('segment', 'file', 'app/main.ts'),
          node('prefix-src', 'file', 'src/apple.ts'),
          node('exact', 'file', 'lib/app'),
          node('prefix-lib', 'file', 'lib/apple.ts'),
          node('miss', 'file', 'src/other.ts'),
        ],
        edges: [],
      },
    });

    expect(searchGraphNodes(ranked, 'APP').map((n) => n.key)).toEqual([
      'exact',
      // Equal rank and label: the path breaks the tie.
      'prefix-lib',
      'prefix-src',
      'segment',
      'label-sub',
      'path-sub',
    ]);
  });
});

describe('workspace URL search params', () => {
  it('parses kinds and classes canonically and drops invalid entries', () => {
    expect(parseNodeKindsParam('folder,file')).toEqual(['file', 'folder']);
    expect(parseNodeKindsParam('bogus')).toBeUndefined();
    expect(parseNodeKindsParam(undefined)).toBeUndefined();
    expect(parseNodeKindsParam('')).toBeUndefined();
    expect(parseFileClassesParam('test,source,nope')).toEqual(['source', 'test']);
    expect(parseFileClassesParam(undefined)).toBeUndefined();
  });

  it('serializes in canonical order and round-trips', () => {
    expect(serializeNodeKindsParam(['folder', 'file'])).toBeUndefined();
    expect(serializeNodeKindsParam(['package', 'file'])).toBe('file,package');
    expect(serializeNodeKindsParam([])).toBeUndefined();
    expect(serializeFileClassesParam(['source', 'entry'])).toBeUndefined();
    expect(serializeFileClassesParam([])).toBe('all');
    expect(parseFileClassesParam('all')).toEqual([]);
    expect(parseFileClassesParam(['all'])).toEqual([]);
    expect(serializeFileClassesParam(['bogus'])).toBeUndefined();
    expect(isDefaultNodeKinds(['folder', 'file'])).toBe(true);
    expect(isDefaultNodeKinds(['file', 'package'])).toBe(false);
    expect(isDefaultFileClasses(['source', 'entry'])).toBe(true);
    expect(isDefaultFileClasses(['source'])).toBe(false);
    expect(serializeFileClassesParam(['test', 'source'])).toBe('source,test');
    expect(parseNodeKindsParam(serializeNodeKindsParam(['folder', 'package']))).toEqual([
      'package',
      'folder',
    ]);
    expect(parseFileClassesParam(serializeFileClassesParam(['doc', 'entry']))).toEqual([
      'entry',
      'doc',
    ]);
  });

  it('resolves search params into filter and overlay with defaults', () => {
    const fallback = filterFromSearchParams({});
    expect([...fallback.nodeKinds].sort()).toEqual(['file', 'folder']);
    expect([...fallback.fileClasses].sort()).toEqual(['entry', 'source']);
    const allClasses = filterFromSearchParams({ classes: 'all' });
    expect(allClasses.fileClasses.size).toBe(0);
    const restored = filterFromSearchParams({ kinds: 'file,folder', classes: 'source' });
    expect(isNodeVisible(mustNode('folder-src'), restored)).toBe(true);
    expect(isNodeVisible(mustNode('file-low'), restored)).toBe(true);
    expect(isNodeVisible(mustNode('file-high'), restored)).toBe(false);
    expect(overlayFromSearchParams({})).toEqual({ colorBy: 'community', sizeBy: 'imports' });
    expect(overlayFromSearchParams({ colorBy: 'complexity', sizeBy: 'complexity' })).toEqual({
      colorBy: 'complexity',
      sizeBy: 'complexity',
    });
    expect(overlayFromSearchParams({ colorBy: 'bogus', sizeBy: 'bogus' })).toEqual({
      colorBy: 'community',
      sizeBy: 'imports',
    });
  });

  it('formats node kinds and file classes for display', () => {
    expect(formatNodeKindLabel('file')).toBe('File');
    expect(formatNodeKindLabel('folder')).toBe('Folder');
    expect(formatNodeKindLabel('package')).toBe('Package');
    expect(formatNodeKindLabel('repo')).toBe('Repository');

    expect(formatFileClassLabel('entry')).toBe('Entry');
    expect(formatFileClassLabel('source')).toBe('Source');
    expect(formatFileClassLabel('custom')).toBe('custom');
  });
});
