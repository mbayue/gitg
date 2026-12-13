import type {
  AnalysisDependency,
  AnalysisDiagnostic,
  AnalysisPackage,
  AnalysisView,
  StoredGraphNode,
} from '@/api/contracts';
import type { ParsedGraph } from '@/modules/graph';

/**
 * Fixture analyses for the Answer component tests. Every value mirrors what
 * the parser can store; the odd name proves rows render repository text safely.
 */

const OWNER = { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' };

export const BASE_VIEW: AnalysisView = {
  id: '11111111-2222-4333-8444-555555555555',
  repository: OWNER,
  commitSha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'main',
  status: 'completed',
  stage: 'analysis.completed',
  progress: 100,
  errorCode: null,
  truncated: false,
  counts: { files: 28, folders: 20, nodes: 49, edges: 57 },
  packages: null,
  dependencies: null,
  diagnostics: [],
  createdAt: '2026-12-11T14:35:00.000Z',
  updatedAt: '2026-12-11T14:36:03.788Z',
  startedAt: '2026-12-11T14:35:10.000Z',
  completedAt: '2026-12-11T14:36:03.788Z',
};

export function analysis(
  overrides: Partial<AnalysisView> & {
    readonly packages?: AnalysisPackage[] | null;
    readonly dependencies?: AnalysisDependency[] | null;
  },
): AnalysisView {
  return { ...BASE_VIEW, ...overrides };
}

const PACKAGES: AnalysisPackage[] = [
  {
    ecosystem: 'npm',
    manager: 'npm',
    name: 'gitg-mock',
    rootPath: '',
    manifestPath: 'package.json',
  },
  {
    ecosystem: 'npm',
    manager: 'pnpm',
    name: '@gitg/web',
    rootPath: 'apps/web',
    manifestPath: 'apps/web/package.json',
  },
  {
    ecosystem: 'cargo',
    manager: 'cargo',
    name: 'core',
    rootPath: 'crates/core',
    manifestPath: 'crates/core/Cargo.toml',
  },
  {
    ecosystem: 'pip',
    manager: 'pip',
    name: 'service',
    rootPath: 'services/api',
    manifestPath: 'services/api/pyproject.toml',
  },
  {
    ecosystem: 'go',
    manager: 'go',
    name: undefined,
    rootPath: 'cmd/go',
    manifestPath: 'cmd/go/go.mod',
  },
];

function dependency(
  name: string,
  ecosystem: string,
  kind: string,
  packageRootPath: string,
  manifestPath: string,
  versionSpec?: string,
): AnalysisDependency {
  return { ecosystem, name, kind, packageRootPath, manifestPath, versionSpec };
}

const DEPENDENCIES: AnalysisDependency[] = [
  dependency('react', 'npm', 'prod', '', 'package.json', '^19.3.1'),
  dependency('React', 'npm', 'dev', 'apps/web', 'apps/web/package.json', '^18.0.0'),
  dependency('react-dom', 'npm', 'prod', 'apps/web', 'apps/web/package.json', '^19.3.1'),
  dependency('serde_json', 'cargo', 'prod', 'crates/core', 'crates/core/Cargo.toml', '1'),
  dependency('serde-json', 'cargo', 'dev', 'crates/core', 'crates/core/Cargo.toml', '1'),
  dependency('Django', 'pip', 'prod', 'services/api', 'services/api/pyproject.toml', '>=5'),
  dependency(
    'djangorestframework',
    'pip',
    'prod',
    'services/api',
    'services/api/pyproject.toml',
    '>=3',
  ),
  dependency('github.com/React/foo', 'go', 'prod', 'cmd/go', 'cmd/go/go.mod'),
  dependency('<img src=x onerror="alert(1)">', 'npm', 'prod', '', 'package.json'),
];

export const TABLE_VIEW: AnalysisView = analysis({
  packages: PACKAGES,
  dependencies: DEPENDENCIES,
});

export const TRUNCATED_VIEW: AnalysisView = analysis({
  truncated: true,
  packages: PACKAGES,
  dependencies: DEPENDENCIES,
});

/** 10,000 declared dependencies across 10,000 packages: the responsiveness fixture. */
export function largeView(rowCount = 10_000): AnalysisView {
  const packages: AnalysisPackage[] = [];
  const dependencies: AnalysisDependency[] = [];
  for (let index = 0; index < rowCount; index += 1) {
    const rootPath = `packages/p${index}`;
    const manifestPath = `${rootPath}/package.json`;
    packages.push({
      ecosystem: 'npm',
      manager: 'npm',
      name: `pkg-${index}`,
      rootPath,
      manifestPath,
    });
    dependencies.push(
      dependency(`dep-${index % 500}`, 'npm', 'prod', rootPath, manifestPath, '^1.0.0'),
    );
  }
  return analysis({ packages, dependencies });
}

const MIX_DEPENDENCIES: AnalysisDependency[] = [
  dependency('react', 'npm', 'prod', '', 'package.json'),
  dependency('zod', 'npm', 'prod', '', 'package.json'),
  dependency('react-dom', 'npm', 'prod', '', 'package.json'),
  dependency('typescript', 'npm', 'dev', '', 'package.json'),
  dependency('requests', 'pypi', 'prod', '', 'requirements.txt'),
  dependency('serde', 'cargo', 'dev', '', 'Cargo.toml'),
];

const MIX_DIAGNOSTICS: AnalysisDiagnostic[] = [
  { path: 'src/a.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
  { path: 'src/b.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
  { path: 'src/c.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
  { path: 'graph/nodes.json', code: 'graph_nodes_capped', message: 'Node budget reached' },
  { path: 'graph/edges.json', code: 'graph_nodes_capped', message: 'Node budget reached' },
  { path: null, code: 'diagnostic_limit_reached', message: 'Too many diagnostics' },
];

/**
 * A mixed-ecosystem analysis for the chart and diagnostics golden programs:
 * four npm, one PyPI and one Cargo dependency (four prod, two dev) and six
 * diagnostics across three codes. Overrides produce the empty and capped
 * states the same way the stored rows do.
 */
export function analysisView(overrides: Partial<AnalysisView> = {}): AnalysisView {
  return analysis({
    dependencies: MIX_DEPENDENCIES,
    diagnostics: MIX_DIAGNOSTICS,
    counts: { files: 120, folders: 12, nodes: 80, edges: 140 },
    ...overrides,
  });
}

function graphNode(
  key: string,
  kind: StoredGraphNode['attributes']['kind'],
  path: string,
  extra: Partial<StoredGraphNode['attributes']> = {},
): StoredGraphNode {
  return { key, attributes: { kind, path, label: path.split('/').pop() ?? path, ...extra } };
}

/**
 * A small stored graph for the graph-backed components: `c` imports `b`,
 * `b` and the test file import `a`, so the blast radius of `a.ts` is hop 1
 * (`b.ts`, `a.test.ts`) then hop 2 (`c.ts`). Degrees: a=3, b=c=2, test=1.
 */
export const GRAPH_FIXTURE: ParsedGraph = {
  analysisId: '11111111-2222-4333-8444-555555555555',
  sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  truncated: false,
  nodes: [
    graphNode('repo', 'repo', ''),
    graphNode('pkg-app', 'package', 'apps/web', {
      packages: [
        { ecosystem: 'npm', manager: 'npm', name: 'web', manifestPath: 'apps/web/package.json' },
      ],
    }),
    graphNode('folder-src', 'folder', 'src'),
    graphNode('file-a', 'file', 'src/a.ts', {
      fileClass: 'source',
      community: 0,
      importsIn: 2,
      importsOut: 1,
      metrics: { path: 'src/a.ts', loc: 10, importCount: 1, exportCount: 2, complexityScore: 0.5 },
    }),
    graphNode('file-b', 'file', 'src/b.ts', {
      fileClass: 'source',
      community: 0,
      importsIn: 1,
      importsOut: 1,
      metrics: { path: 'src/b.ts', loc: 5, importCount: 1, exportCount: 1, complexityScore: 0.2 },
    }),
    graphNode('file-c', 'file', 'src/c.ts', {
      fileClass: 'source',
      community: 1,
      importsIn: 0,
      importsOut: 2,
    }),
    graphNode('file-test', 'file', 'src/a.test.ts', {
      fileClass: 'test',
      community: 0,
      importsIn: 0,
      importsOut: 1,
    }),
    graphNode('file-doc', 'file', 'docs/guide.md', {
      fileClass: 'doc',
      community: 1,
      importsIn: 0,
      importsOut: 0,
    }),
    graphNode('file-lonely', 'file', 'lonely.ts', {
      fileClass: 'source',
      community: 1,
      importsIn: 0,
      importsOut: 0,
    }),
  ],
  edges: [
    { key: 'e1', source: 'repo', target: 'folder-src', attributes: { type: 'contains' } },
    { key: 'e2', source: 'folder-src', target: 'file-a', attributes: { type: 'contains' } },
    { key: 'e3', source: 'folder-src', target: 'file-b', attributes: { type: 'contains' } },
    { key: 'e4', source: 'folder-src', target: 'file-c', attributes: { type: 'contains' } },
    { key: 'e5', source: 'file-c', target: 'file-b', attributes: { type: 'imports' } },
    { key: 'e6', source: 'file-b', target: 'file-a', attributes: { type: 'imports' } },
    { key: 'e7', source: 'file-test', target: 'file-a', attributes: { type: 'imports' } },
    { key: 'e8', source: 'pkg-app', target: 'repo', attributes: { type: 'depends_on' } },
  ],
};
