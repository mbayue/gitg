import { describe, expect, it } from 'bun:test';
import { computeGraphInsights, parseGraphBody } from '@/modules/graph';
import { FIXTURE } from './graph-fixture';

const graph = parseGraphBody(FIXTURE);

describe('computeGraphInsights', () => {
  it('computes real hotspots, blast-radius rankings, community areas, and deepest chain', () => {
    const insights = computeGraphInsights(graph);

    expect(insights.totalFiles).toBe(5);
    expect(insights.totalImports).toBe(3);
    expect(insights.totalLoc).toBeNull();
    expect(insights.maxBlastRadius).toBe(3);
    expect(insights.mostConnected[0]?.nodeId).toBe('file-a');
    expect(insights.largestBlastRadius[0]).toEqual(
      expect.objectContaining({
        nodeId: 'file-a',
        blastCount: 3,
      }),
    );

    expect(insights.areas.map((area) => [area.community, area.fileCount])).toEqual([
      [0, 3],
      [1, 2],
    ]);

    expect(insights.longestChain).not.toBeNull();
    expect(insights.longestChain?.origin.key).toBe('file-a');
    expect(insights.longestChain?.target.key).toBe('file-c');
    expect(insights.longestChain?.depth).toBe(2);
    expect(insights.longestChain?.chain.map((node) => node.key)).toEqual([
      'file-a',
      'file-b',
      'file-c',
    ]);
    expect(insights.starterNode?.key).toBe('file-a');
  });

  it('handles an empty graph cleanly without inventing metrics', () => {
    const empty = parseGraphBody({
      ...FIXTURE,
      graph: { options: {}, attributes: {}, nodes: [], edges: [] },
    });
    const insights = computeGraphInsights(empty);

    expect(insights.totalFiles).toBe(0);
    expect(insights.totalImports).toBe(0);
    expect(insights.totalLoc).toBeNull();
    expect(insights.maxBlastRadius).toBe(0);
    expect(insights.mostConnected).toEqual([]);
    expect(insights.largestBlastRadius).toEqual([]);
    expect(insights.areas).toEqual([]);
    expect(insights.longestChain).toBeNull();
    expect(insights.starterNode).toBeNull();
  });
});
