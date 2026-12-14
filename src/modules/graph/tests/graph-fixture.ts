import type { StoredGraphBody } from '@/api/contracts';

/**
 * The shared stored graph for the Graph UI module tests. It lives outside any
 * `.test.ts` file so importing it never loads (and reruns) another file's tests.
 */

export function node(
  key: string,
  kind: 'repo' | 'folder' | 'file' | 'package',
  path: string,
  extra: Partial<StoredGraphBody['graph']['nodes'][number]['attributes']> = {},
): StoredGraphBody['graph']['nodes'][number] {
  return { key, attributes: { kind, path, label: path.split('/').pop() ?? path, ...extra } };
}

export const FIXTURE: StoredGraphBody = {
  analysisId: '11111111-2222-4333-8444-555555555555',
  sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  truncated: false,
  graph: {
    options: {},
    attributes: {},
    nodes: [
      node('repo', 'repo', ''),
      node('pkg-app', 'package', 'apps/web', {
        packages: [
          { ecosystem: 'npm', manager: 'npm', name: 'web', manifestPath: 'apps/web/package.json' },
        ],
      }),
      node('folder-src', 'folder', 'src'),
      node('file-a', 'file', 'src/a.ts', {
        fileClass: 'source',
        community: 0,
        importsIn: 1,
        importsOut: 1,
      }),
      node('file-b', 'file', 'src/b.ts', {
        fileClass: 'source',
        community: 0,
        importsIn: 1,
        importsOut: 1,
      }),
      node('file-c', 'file', 'src/c.ts', {
        fileClass: 'source',
        community: 1,
        importsIn: 0,
        importsOut: 2,
      }),
      node('file-test', 'file', 'src/a.test.ts', {
        fileClass: 'test',
        community: 0,
        importsIn: 0,
        importsOut: 1,
      }),
      node('file-lonely', 'file', 'lonely.ts', {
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
  },
};
