import type { AnalysisView } from '@/api/contracts';

/**
 * Stored analyses for the `Answer` component golden programs. Fixed facts, no
 * I/O: a mixed-ecosystem repository with grouped diagnostics, plus variants for
 * the empty, missing and capped states.
 */

export function analysisView(overrides: Partial<AnalysisView> = {}): AnalysisView {
  return {
    id: '9f8e7d6c-5b4a-4312-8f0e-1d2c3b4a5968',
    repository: { owner: 'fixture', repo: 'mix', fullName: 'fixture/mix' },
    commitSha: '3f9c1ae5b1a4c9d2e7f8a0b1c2d3e4f5a6b7c8d9',
    ref: 'main',
    status: 'completed',
    stage: 'analysis.completed',
    progress: 100,
    errorCode: null,
    truncated: false,
    counts: { files: 120, folders: 12, nodes: 80, edges: 140 },
    packages: [
      {
        ecosystem: 'npm',
        manager: 'bun',
        name: 'fixture-core',
        rootPath: '',
        manifestPath: 'package.json',
      },
    ],
    dependencies: [
      {
        ecosystem: 'npm',
        name: 'react',
        kind: 'prod',
        manifestPath: 'package.json',
        packageRootPath: '',
      },
      {
        ecosystem: 'npm',
        name: 'zod',
        kind: 'prod',
        manifestPath: 'package.json',
        packageRootPath: '',
      },
      {
        ecosystem: 'npm',
        name: 'react-dom',
        kind: 'prod',
        manifestPath: 'package.json',
        packageRootPath: '',
      },
      {
        ecosystem: 'npm',
        name: 'typescript',
        kind: 'dev',
        manifestPath: 'package.json',
        packageRootPath: '',
      },
      {
        ecosystem: 'pypi',
        name: 'requests',
        kind: 'prod',
        manifestPath: 'requirements.txt',
        packageRootPath: '',
      },
      {
        ecosystem: 'cargo',
        name: 'serde',
        kind: 'dev',
        manifestPath: 'Cargo.toml',
        packageRootPath: '',
      },
    ],
    diagnostics: [
      { path: 'src/a.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
      { path: 'src/b.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
      { path: 'src/c.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
      { path: 'graph/nodes.json', code: 'graph_nodes_capped', message: 'Node budget reached' },
      { path: 'graph/edges.json', code: 'graph_nodes_capped', message: 'Node budget reached' },
      { path: null, code: 'diagnostic_limit_reached', message: 'Too many diagnostics' },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:02.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    completedAt: '2026-01-01T00:00:02.000Z',
    ...overrides,
  };
}
