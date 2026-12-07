import type { ImportReference, ParsedSnapshot } from '../../../parser/index';
import type { GraphBuildInput } from '../../index';

function file(path: string): GraphBuildInput['files'][number] {
  return { path, size: 10, fileClass: 'source' };
}

function ref(fromPath: string, targetPath: string): ImportReference {
  return {
    fromPath,
    specifier: targetPath,
    line: 1,
    typeOnly: false,
    resolution: { kind: 'file', targetPath },
  };
}

function parsedSnapshot(importReferences: readonly ImportReference[]): ParsedSnapshot {
  return {
    importReferences,
    packages: [],
    dependencies: [],
    fileMetrics: [],
    diagnostics: [],
    truncated: false,
  };
}

/**
 * Two dense clusters of files joined by one bridge import. Shared by the
 * in-process test and the cross-process probe so both build exactly the same
 * input.
 */
export const COMMUNITY_INPUT: GraphBuildInput = {
  repository: { owner: 'octo', name: 'clusters' },
  files: [
    file('src/a1.ts'),
    file('src/a2.ts'),
    file('src/a3.ts'),
    file('src/a4.ts'),
    file('src/b1.ts'),
    file('src/b2.ts'),
    file('src/b3.ts'),
    file('src/b4.ts'),
  ],
  parsed: parsedSnapshot([
    ref('src/a1.ts', 'src/a2.ts'),
    ref('src/a1.ts', 'src/a3.ts'),
    ref('src/a1.ts', 'src/a4.ts'),
    ref('src/a2.ts', 'src/a1.ts'),
    ref('src/a2.ts', 'src/a3.ts'),
    ref('src/a2.ts', 'src/a4.ts'),
    ref('src/a3.ts', 'src/a1.ts'),
    ref('src/a3.ts', 'src/a2.ts'),
    ref('src/a3.ts', 'src/a4.ts'),
    ref('src/a4.ts', 'src/a1.ts'),
    ref('src/a4.ts', 'src/a2.ts'),
    ref('src/a4.ts', 'src/a3.ts'),
    ref('src/b1.ts', 'src/b2.ts'),
    ref('src/b1.ts', 'src/b3.ts'),
    ref('src/b1.ts', 'src/b4.ts'),
    ref('src/b2.ts', 'src/b1.ts'),
    ref('src/b2.ts', 'src/b3.ts'),
    ref('src/b2.ts', 'src/b4.ts'),
    ref('src/b3.ts', 'src/b1.ts'),
    ref('src/b3.ts', 'src/b2.ts'),
    ref('src/b3.ts', 'src/b4.ts'),
    ref('src/b4.ts', 'src/b1.ts'),
    ref('src/b4.ts', 'src/b2.ts'),
    ref('src/b4.ts', 'src/b3.ts'),
    ref('src/a1.ts', 'src/b1.ts'),
  ]),
};

export function fileCommunities(graph: {
  forEachNode(callback: (key: string, attributes: Record<string, unknown>) => void): void;
}): Record<string, number> {
  const communities: Record<string, number> = {};
  graph.forEachNode((key, attributes) => {
    if (attributes.kind === 'file' && typeof attributes.community === 'number') {
      communities[key] = attributes.community;
    }
  });
  return communities;
}
