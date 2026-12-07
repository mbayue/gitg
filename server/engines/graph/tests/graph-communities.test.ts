import { describe, expect, it } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { ImportReference, ParsedSnapshot } from '../../parser/index';
import {
  buildGraph,
  type GraphBuildInput,
  type GraphEngineInputFile,
  serializeGraph,
} from '../index';
import { COMMUNITY_INPUT, fileCommunities } from './fixtures/community-input';

function input(overrides: Partial<GraphBuildInput> = {}): GraphBuildInput {
  return {
    repository: { owner: 'octo', name: 'hello' },
    files: [],
    parsed: {
      importReferences: [],
      packages: [],
      dependencies: [],
      fileMetrics: [],
      diagnostics: [],
      truncated: false,
    },
    ...overrides,
  };
}

function file(path: string): GraphEngineInputFile {
  return { path, size: 10, fileClass: 'source' };
}

const CLUSTER_A = ['file:src/a1.ts', 'file:src/a2.ts', 'file:src/a3.ts', 'file:src/a4.ts'];
const CLUSTER_B = ['file:src/b1.ts', 'file:src/b2.ts', 'file:src/b3.ts', 'file:src/b4.ts'];

const PROBE_PATH = fileURLToPath(new URL('./fixtures/community-probe.ts', import.meta.url));

interface ProbeOutput {
  readonly communities: Record<string, number>;
  readonly serialized: string;
}

function runProbe(): ProbeOutput {
  const child = Bun.spawnSync({
    cmd: [process.execPath, PROBE_PATH],
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(child.exitCode).toBe(0);
  return JSON.parse(child.stdout.toString()) as ProbeOutput;
}

describe('deterministic communities', () => {
  it('gives the same community ids and byte-identical serialization across runs', () => {
    const first = buildGraph(COMMUNITY_INPUT);
    const second = buildGraph(COMMUNITY_INPUT);

    expect(fileCommunities(first.graph)).toEqual(fileCommunities(second.graph));
    expect(serializeGraph(first)).toBe(serializeGraph(second));
  });

  it('gives the same community ids and bytes in two separate processes', () => {
    const inProcess = buildGraph(COMMUNITY_INPUT);
    const first = runProbe();
    const second = runProbe();

    expect(first).toEqual(second);
    expect(first.communities).toEqual(fileCommunities(inProcess.graph));
    expect(first.serialized).toBe(serializeGraph(inProcess));
  });

  it('splits two dense clusters joined by one edge into two communities', () => {
    const { graph, communityCount } = buildGraph(COMMUNITY_INPUT);
    const communities = fileCommunities(graph);

    expect(communityCount).toBe(2);
    expect(new Set(Object.values(communities)).size).toBe(2);

    const aCommunity = new Set(CLUSTER_A.map((key) => communities[key]));
    const bCommunity = new Set(CLUSTER_B.map((key) => communities[key]));
    expect(aCommunity.size).toBe(1);
    expect(bCommunity.size).toBe(1);
    expect([...aCommunity][0]).not.toBe([...bCommunity][0]);
  });

  it('gives every file node an integer community and isolated files their own', () => {
    const withLonely = input({
      files: [...COMMUNITY_INPUT.files, file('src/lonely.ts')],
      parsed: COMMUNITY_INPUT.parsed,
    });

    const { graph, communityCount } = buildGraph(withLonely);
    const communities = fileCommunities(graph);

    for (const id of Object.values(communities)) {
      expect(Number.isInteger(id)).toBe(true);
      expect(id).toBeGreaterThanOrEqual(0);
    }

    const lonely = communities['file:src/lonely.ts'];
    expect(lonely).toBeDefined();
    const shared = new Set([...CLUSTER_A, ...CLUSTER_B].map((key) => communities[key]));
    expect(shared.has(lonely as number)).toBe(false);
    expect(communityCount).toBe(3);
  });

  it('assigns a community to files that only import type-only references', () => {
    const importReferences: ImportReference[] = [
      {
        fromPath: 'src/a.ts',
        specifier: 'src/b.ts',
        line: 1,
        typeOnly: true,
        resolution: { kind: 'file', targetPath: 'src/b.ts' },
      },
    ];
    const parsed: ParsedSnapshot = {
      importReferences,
      packages: [],
      dependencies: [],
      fileMetrics: [],
      diagnostics: [],
      truncated: false,
    };

    const { graph, communityCount } = buildGraph(
      input({ files: [file('src/a.ts'), file('src/b.ts')], parsed }),
    );
    const communities = fileCommunities(graph);

    expect(communityCount).toBe(1);
    expect(communities['file:src/a.ts']).toBe(communities['file:src/b.ts']);
  });
});

describe('community detection performance', () => {
  it('clusters a 15,000-file, 100,000-import graph inside the wall-clock guard', () => {
    const FILES = 15_000;
    const IMPORTS = 100_000;

    const files: GraphEngineInputFile[] = Array.from({ length: FILES }, (_unused, index) =>
      file(`f${index.toString().padStart(5, '0')}.ts`),
    );
    const importReferences: ImportReference[] = [];
    for (let index = 0; index < FILES && importReferences.length < IMPORTS; index += 1) {
      for (let hop = 1; hop <= 7 && importReferences.length < IMPORTS; hop += 1) {
        let target = (index * 7919 + hop * 104_729) % FILES;
        if (target === index) target = (target + 1) % FILES;
        importReferences.push({
          fromPath: files[index]?.path ?? '',
          specifier: files[target]?.path ?? '',
          line: hop,
          typeOnly: false,
          resolution: { kind: 'file', targetPath: files[target]?.path ?? '' },
        });
      }
    }
    const parsed: ParsedSnapshot = {
      importReferences,
      packages: [],
      dependencies: [],
      fileMetrics: [],
      diagnostics: [],
      truncated: false,
    };

    const started = performance.now();
    const result = buildGraph(
      input({
        files,
        parsed,
        limits: { maxNodes: FILES + 1, maxEdges: IMPORTS * 2 },
      }),
    );
    const elapsed = performance.now() - started;

    expect(result.graph.order).toBe(FILES + 1);
    expect(result.communityCount).toBeGreaterThan(0);
    expect(result.truncated).toBe(false);
    expect(elapsed).toBeLessThan(15_000);
  });
});
