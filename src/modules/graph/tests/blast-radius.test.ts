import { describe, expect, it } from 'bun:test';
import type { StoredGraphBody } from '@/api/contracts';
import {
  blastRadiusHops,
  parseGraphBody,
  resolveFocusGraph,
  traceBlastRadiusFocus,
} from '@/modules/graph';
import { node } from './graph-fixture';

/**
 * The client blast-radius walk must agree with the server engine's
 * `blastRadius` (server/engines/graph/tests/graph-blast-radius.test.ts):
 * importers of a containing folder or package that is an `imports` target
 * count as one hop from every file inside it.
 */

type StoredEdge = StoredGraphBody['graph']['edges'][number];

function contains(source: string, target: string): StoredEdge {
  return { key: `contains:${source}>${target}`, source, target, attributes: { type: 'contains' } };
}

function imports(source: string, target: string): StoredEdge {
  return { key: `imports:${source}>${target}`, source, target, attributes: { type: 'imports' } };
}

function body(
  nodes: StoredGraphBody['graph']['nodes'],
  edges: StoredGraphBody['graph']['edges'],
): StoredGraphBody {
  return {
    analysisId: '11111111-2222-4333-8444-555555555555',
    sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
    truncated: false,
    graph: { options: {}, attributes: {}, nodes, edges },
  };
}

const APP_A = 'file:packages/app/src/a.ts';
const APP_Z = 'file:packages/app/src/z.ts';
const UI_INDEX = 'file:packages/ui/index.ts';
const UI_MANIFEST = 'file:packages/ui/package.json';
const UI_PACKAGE = 'package:packages/ui';

/** Workspace fixture: `packages/app/src/a.ts` imports the `@acme/ui` package, not a file in it. */
const workspace = parseGraphBody(
  body(
    [
      node('repo:', 'repo', ''),
      node('folder:packages', 'folder', 'packages'),
      node('package:packages/app', 'package', 'packages/app'),
      node('folder:packages/app/src', 'folder', 'packages/app/src'),
      node('file:packages/app/package.json', 'file', 'packages/app/package.json'),
      node(APP_A, 'file', 'packages/app/src/a.ts', { fileClass: 'source' }),
      node(APP_Z, 'file', 'packages/app/src/z.ts', { fileClass: 'source' }),
      node(UI_PACKAGE, 'package', 'packages/ui'),
      node(UI_MANIFEST, 'file', 'packages/ui/package.json', { fileClass: 'config' }),
      node(UI_INDEX, 'file', 'packages/ui/index.ts', { fileClass: 'source' }),
    ],
    [
      contains('repo:', 'folder:packages'),
      contains('folder:packages', 'package:packages/app'),
      contains('package:packages/app', 'file:packages/app/package.json'),
      contains('package:packages/app', 'folder:packages/app/src'),
      contains('folder:packages/app/src', APP_A),
      contains('folder:packages/app/src', APP_Z),
      contains('folder:packages', UI_PACKAGE),
      contains(UI_PACKAGE, UI_MANIFEST),
      contains(UI_PACKAGE, UI_INDEX),
      imports(APP_A, UI_PACKAGE),
      imports(APP_Z, APP_A),
    ],
  ),
);

const GO_H = 'file:svc/api/h.go';
const GO_X = 'file:svc/api/x.go';
const GO_D = 'file:svc/db/d.go';
const GO_DB_DIR = 'folder:svc/db';

/** Go fixture: `svc/api/h.go` imports the `svc/db` directory; `x.go` imports `h.go`. */
const goApp = parseGraphBody(
  body(
    [
      node('repo:', 'repo', ''),
      node('folder:svc', 'folder', 'svc'),
      node('folder:svc/api', 'folder', 'svc/api'),
      node(GO_DB_DIR, 'folder', 'svc/db'),
      node(GO_H, 'file', 'svc/api/h.go'),
      node(GO_X, 'file', 'svc/api/x.go'),
      node(GO_D, 'file', 'svc/db/d.go'),
    ],
    [
      contains('repo:', 'folder:svc'),
      contains('folder:svc', 'folder:svc/api'),
      contains('folder:svc', GO_DB_DIR),
      contains('folder:svc/api', GO_H),
      contains('folder:svc/api', GO_X),
      contains(GO_DB_DIR, GO_D),
      imports(GO_H, GO_DB_DIR),
      imports(GO_X, GO_H),
    ],
  ),
);

describe('blast radius through containment ancestors', () => {
  it('credits the importer of a package target to the file inside it at hop 1', () => {
    expect([...blastRadiusHops(workspace, [UI_INDEX])]).toEqual([
      [UI_INDEX, 0],
      [APP_A, 1],
      [APP_Z, 2],
    ]);
    expect([...blastRadiusHops(workspace, [UI_INDEX], 1)]).toEqual([
      [UI_INDEX, 0],
      [APP_A, 1],
    ]);
    expect([...blastRadiusHops(workspace, [UI_INDEX], 0)]).toEqual([[UI_INDEX, 0]]);
  });

  it('gives FocusGraph and the Inspector trace the same workspace importers', () => {
    const expected = [APP_A, APP_Z, UI_INDEX];
    expect(
      resolveFocusGraph(workspace, { kind: 'blastRadius', path: 'packages/ui/index.ts' }).ids,
    ).toEqual(expected);
    expect(traceBlastRadiusFocus(workspace, UI_INDEX)?.ids).toEqual(expected);
  });

  it('seeds a package target with its direct importers', () => {
    expect(resolveFocusGraph(workspace, { kind: 'blastRadius', nodeId: UI_PACKAGE }).ids).toEqual([
      APP_A,
      APP_Z,
      UI_INDEX,
      UI_MANIFEST,
      UI_PACKAGE,
    ]);
  });

  it('follows a Go directory import and counts it as one hop', () => {
    expect([...blastRadiusHops(goApp, [GO_D])]).toEqual([
      [GO_D, 0],
      [GO_H, 1],
      [GO_X, 2],
    ]);
    expect([...blastRadiusHops(goApp, [GO_D], 1).keys()]).toEqual([GO_D, GO_H]);
    expect(resolveFocusGraph(goApp, { kind: 'blastRadius', nodeId: GO_DB_DIR }).ids).toEqual([
      GO_H,
      GO_X,
      GO_D,
      GO_DB_DIR,
    ]);
  });
});
