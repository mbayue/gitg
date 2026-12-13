import type { WorldView } from '@/modules/answer';
import { analysis } from './fixtures';

/**
 * Fixture Worlds for the World cards. The package World is a monorepo; the
 * folder World is a single-package repository; the empty one proves the cards
 * say so instead of drawing a blank space.
 */

export const PACKAGE_WORLD: WorldView = {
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
      subfolders: [
        { path: 'src', label: 'src', files: 18 },
        { path: 'scripts', label: 'scripts', files: 3 },
      ],
    },
  ],
  bridges: [{ from: 'repo:mock/gitg', to: 'package:packages/mini', weight: 1 }],
  diagnosticsByIsland: [{ island: 'repo:mock/gitg', count: 1 }],
  truncated: false,
};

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
      subfolders: [
        { path: 'src/lib', label: 'lib', files: 30 },
        { path: 'src/app', label: 'app', files: 10 },
      ],
    },
  ],
  bridges: [
    { from: 'folder:test', to: 'folder:src', weight: 178 },
    { from: 'folder:example', to: 'folder:src', weight: 40 },
  ],
  diagnosticsByIsland: [],
  truncated: false,
};

export const EMPTY_WORLD: WorldView = {
  level: 'folders',
  islands: [],
  bridges: [],
  diagnosticsByIsland: [],
  truncated: false,
};

export const WORLD_VIEW = analysis({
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
  ],
  diagnostics: [{ path: 'src/secret-file.ts', code: 'source_parse_partial', message: 'secret' }],
});

export const TRUNCATED_VIEW = analysis({ truncated: true });
