import type { AnalysisDependency, AnalysisPackage, AnalysisView } from '@/api/contracts';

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
