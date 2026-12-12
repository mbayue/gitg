import { describe, expect, it } from 'bun:test';
import type { WorldView } from '@/api/contracts';
import { hashKey, layoutWorld, mostConnectedIsland } from '@/modules/world';
import { WORLD } from './fixtures';

function wideWorld(): WorldView {
  const islands = Array.from({ length: 12 }, (_, index) => ({
    key: `package:packages/p${index}`,
    label: `p${index}`,
    kind: 'package' as const,
    path: `packages/p${index}`,
    files: 4 + index * 3,
    subfolders: [],
  }));
  const bridges = islands.slice(1).map((island) => ({
    from: island.key,
    to: islands[0]?.key ?? island.key,
    weight: 1,
  }));
  return { level: 'packages', islands, bridges, diagnosticsByIsland: [], truncated: false };
}

describe('the seeded World layout', () => {
  it('is deterministic for the same Island keys', () => {
    expect(JSON.stringify(layoutWorld(WORLD))).toBe(JSON.stringify(layoutWorld(WORLD)));
  });

  it('puts the most connected Island near the centre', () => {
    const world = wideWorld();
    const core = mostConnectedIsland(world);
    expect(core?.key).toBe('package:packages/p0');

    const placed = layoutWorld(world);
    const centre = placed.find((item) => item.key === core?.key);
    expect(centre?.x).toBeCloseTo(0, 5);
    expect(centre?.y).toBeCloseTo(0.02, 5);
  });

  it('keeps every coast apart after relaxation', () => {
    const placed = layoutWorld(wideWorld());
    for (let left = 0; left < placed.length; left += 1) {
      for (let right = left + 1; right < placed.length; right += 1) {
        const a = placed[left];
        const b = placed[right];
        if (a === undefined || b === undefined) continue;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r + 0.059);
      }
    }
  });

  it('sizes an Island by its file count and derives its shape from its key', () => {
    const placed = layoutWorld(WORLD);
    const root = placed.find((item) => item.key === 'repo:mock/gitg');
    const mini = placed.find((item) => item.key === 'package:packages/mini');
    expect(root?.r ?? 0).toBeGreaterThan(mini?.r ?? 0);
    expect(mini?.seed).toHaveLength(3);
    expect(hashKey('repo:mock/gitg')).not.toBe(hashKey('package:packages/mini'));
  });

  it('lays out nothing for an empty world', () => {
    expect(layoutWorld({ ...WORLD, islands: [], bridges: [] })).toEqual([]);
  });
});
