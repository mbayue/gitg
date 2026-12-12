import type { WorldView } from '@/api/contracts';

/**
 * Deterministic Worlds for the browser suite. The analysis is the real
 * `mock/gitg` one; only the World projection is replaced, so package starters
 * and weighted import bridges can be checked offline. `mock/gitg` itself has
 * folder islands but no bridges.
 */

/**
 * A small monorepo where `@scope/core` is both the largest Package and the one
 * every other Package depends on.
 */
export const PACKAGE_WORLD: WorldView = {
  level: 'packages',
  islands: [
    {
      key: 'package:packages/core',
      label: '@scope/core',
      kind: 'package',
      path: 'packages/core',
      files: 12,
      subfolders: [{ path: 'packages/core/src', label: 'src', files: 10 }],
    },
    {
      key: 'package:packages/ui',
      label: '@scope/ui',
      kind: 'package',
      path: 'packages/ui',
      files: 8,
      subfolders: [],
    },
    {
      key: 'repo:mock/gitg',
      label: 'repository root',
      kind: 'root',
      path: '',
      files: 5,
      subfolders: [],
    },
    {
      key: 'package:packages/tools',
      label: '@scope/tools',
      kind: 'package',
      path: 'packages/tools',
      files: 3,
      subfolders: [],
    },
  ],
  bridges: [
    { from: 'package:packages/ui', to: 'package:packages/core', weight: 1 },
    { from: 'package:packages/tools', to: 'package:packages/core', weight: 1 },
    { from: 'repo:mock/gitg', to: 'package:packages/core', weight: 1 },
  ],
  diagnosticsByIsland: [],
  truncated: false,
};

/**
 * A single-package repository with weighted import bridges: `test` and
 * `example` both import `src`, and `test` is the largest folder.
 */
export const FOLDER_WORLD: WorldView = {
  level: 'folders',
  islands: [
    {
      key: 'folder:test',
      label: 'test',
      kind: 'folder',
      path: 'test',
      files: 180,
      subfolders: [],
    },
    {
      key: 'folder:example',
      label: 'example',
      kind: 'folder',
      path: 'example',
      files: 47,
      subfolders: [],
    },
    {
      key: 'folder:src',
      label: 'src',
      kind: 'folder',
      path: 'src',
      files: 40,
      subfolders: [],
    },
    {
      key: 'folder:.github',
      label: '.github',
      kind: 'folder',
      path: '.github',
      files: 8,
      subfolders: [],
    },
  ],
  bridges: [
    { from: 'folder:test', to: 'folder:src', weight: 178 },
    { from: 'folder:example', to: 'folder:src', weight: 40 },
  ],
  diagnosticsByIsland: [{ island: 'folder:test', count: 2 }],
  truncated: false,
};
