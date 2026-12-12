import type { AnalysisView, WorldView } from '@/api/contracts';

/** A small, deterministic World with two Islands and one bridge. */
export const WORLD: WorldView = {
  level: 'packages',
  islands: [
    {
      key: 'package:packages/mini',
      label: '@zod/mini',
      kind: 'package',
      path: 'packages/mini',
      files: 5,
      subfolders: [{ path: 'packages/mini/src', label: 'src', files: 5 }],
    },
    {
      key: 'repo:mock/gitg',
      label: 'repository root',
      kind: 'root',
      path: '',
      files: 21,
      subfolders: [{ path: 'src', label: 'src', files: 18 }],
    },
  ],
  bridges: [{ from: 'repo:mock/gitg', to: 'package:packages/mini', weight: 1 }],
  diagnosticsByIsland: [{ island: 'repo:mock/gitg', count: 1 }],
  truncated: false,
};

export const VIEW: AnalysisView = {
  id: '11111111-2222-4333-8444-555555555555',
  repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
  commitSha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'main',
  status: 'completed',
  stage: 'analysis.completed',
  progress: 100,
  errorCode: null,
  truncated: false,
  counts: { files: 26, folders: 6, nodes: 32, edges: 40 },
  packages: [
    {
      ecosystem: 'npm',
      manager: 'bun',
      name: 'gitg-mock',
      rootPath: '',
      manifestPath: 'package.json',
    },
    {
      ecosystem: 'npm',
      manager: 'bun',
      name: '@zod/mini',
      rootPath: 'packages/mini',
      manifestPath: 'packages/mini/package.json',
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
      manifestPath: 'packages/mini/package.json',
      packageRootPath: 'packages/mini',
    },
  ],
  diagnostics: [{ path: null, code: 'source_parse_partial', message: 'Parsed with recovery' }],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:02.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  completedAt: '2026-01-01T00:00:02.000Z',
};
