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

/**
 * A World shaped like `colinhacks/zod`: nine Islands, nine Bridges and seven
 * of them into `zod`. Mirrors the graph-engine fixture so the browser stage
 * directions answer the same question the route projects.
 */
export const ZOD_WORLD: WorldView = {
  level: 'packages',
  islands: [
    {
      key: 'package:packages/zod',
      label: 'zod',
      kind: 'package',
      path: 'packages/zod',
      files: 3,
      subfolders: [{ path: 'packages/zod/src', label: 'src', files: 3 }],
    },
    {
      key: 'repo:colinhacks/zod',
      label: 'repository root',
      kind: 'root',
      path: '',
      files: 3,
      subfolders: [],
    },
    {
      key: 'package:packages/mini',
      label: '@zod/mini',
      kind: 'package',
      path: 'packages/mini',
      files: 1,
      subfolders: [],
    },
    {
      key: 'package:packages/bench',
      label: '@zod/benchmarks',
      kind: 'package',
      path: 'packages/bench',
      files: 1,
      subfolders: [],
    },
    {
      key: 'package:packages/docs',
      label: '@zod/docs',
      kind: 'package',
      path: 'packages/docs',
      files: 1,
      subfolders: [],
    },
    {
      key: 'package:packages/integration',
      label: '@zod/integration',
      kind: 'package',
      path: 'packages/integration',
      files: 1,
      subfolders: [],
    },
    {
      key: 'package:packages/resolution',
      label: '@zod/resolution',
      kind: 'package',
      path: 'packages/resolution',
      files: 1,
      subfolders: [],
    },
    {
      key: 'package:packages/treeshake',
      label: '@zod/treeshaking',
      kind: 'package',
      path: 'packages/treeshake',
      files: 1,
      subfolders: [],
    },
    {
      key: 'package:packages/tsc',
      label: '@zod/tsc-perftest',
      kind: 'package',
      path: 'packages/tsc',
      files: 1,
      subfolders: [],
    },
  ],
  bridges: [
    { from: 'package:packages/bench', to: 'package:packages/zod', weight: 1 },
    { from: 'package:packages/integration', to: 'package:packages/zod', weight: 1 },
    { from: 'package:packages/integration', to: 'package:packages/mini', weight: 1 },
    { from: 'package:packages/mini', to: 'package:packages/zod', weight: 1 },
    { from: 'package:packages/resolution', to: 'package:packages/zod', weight: 1 },
    { from: 'package:packages/resolution', to: 'package:packages/mini', weight: 1 },
    { from: 'package:packages/treeshake', to: 'package:packages/zod', weight: 1 },
    { from: 'package:packages/tsc', to: 'package:packages/zod', weight: 1 },
    { from: 'repo:colinhacks/zod', to: 'package:packages/zod', weight: 1 },
  ],
  diagnosticsByIsland: [
    { island: 'package:packages/zod', count: 2 },
    { island: 'package:packages/mini', count: 1 },
    { island: 'repo:colinhacks/zod', count: 2 },
  ],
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
