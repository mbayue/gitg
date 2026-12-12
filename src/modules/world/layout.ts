import type { WorldIsland, WorldView } from '@/api/contracts';

/**
 * The seeded World layout. It is pure and deterministic: the same Island keys
 * always land in the same places, the most connected Island sits near the
 * centre, and a short relaxation keeps the coasts apart without randomness.
 */

/** One Island on the chart, in world units (the camera maps them to pixels). */
export interface WorldLayoutItem {
  readonly key: string;
  readonly label: string;
  readonly files: number;
  readonly x: number;
  readonly y: number;
  /** Coast radius in world units. */
  readonly r: number;
  /** Three phases derived from the key, so an Island's shape never changes. */
  readonly seed: readonly [number, number, number];
}

const RING_X = 1.25;
const RING_Y = 0.8;
const MIN_GAP = 0.06;
const RELAXATION_PASSES = 12;

/** FNV-1a over the Island key: a stable 32-bit seed with no dependency. */
export function hashKey(key: string): number {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Incoming bridges first, then total bridges, then size, then key. */
export function mostConnectedIsland(world: WorldView): WorldIsland | undefined {
  if (world.islands.length === 0) return undefined;
  const incoming = new Map<string, number>();
  const total = new Map<string, number>();
  for (const bridge of world.bridges) {
    incoming.set(bridge.to, (incoming.get(bridge.to) ?? 0) + 1);
    total.set(bridge.from, (total.get(bridge.from) ?? 0) + 1);
    total.set(bridge.to, (total.get(bridge.to) ?? 0) + 1);
  }

  return [...world.islands].sort(
    (left, right) =>
      (incoming.get(right.key) ?? 0) - (incoming.get(left.key) ?? 0) ||
      (total.get(right.key) ?? 0) - (total.get(left.key) ?? 0) ||
      right.files - left.files ||
      left.key.localeCompare(right.key),
  )[0];
}

export function layoutWorld(world: WorldView): WorldLayoutItem[] {
  const islands = world.islands;
  if (islands.length === 0) return [];

  const maxFiles = Math.max(...islands.map((island) => island.files), 1);
  const core = mostConnectedIsland(world);
  if (core === undefined) return [];

  const items = new Map<string, WorldLayoutItem>();
  for (const island of islands) {
    const hash = hashKey(island.key);
    items.set(island.key, {
      key: island.key,
      label: island.label,
      files: island.files,
      x: 0,
      y: 0,
      r: 0.06 + 0.12 * Math.sqrt(island.files / maxFiles),
      seed: [(hash % 628) / 100, ((hash >>> 9) % 628) / 100, ((hash >>> 17) % 628) / 100],
    });
  }

  const rest = islands
    .filter((island) => island.key !== core.key)
    .sort((left, right) => left.key.localeCompare(right.key));
  const coreItem = items.get(core.key);
  if (coreItem !== undefined) {
    items.set(core.key, { ...coreItem, x: 0, y: 0.02 });
  }

  rest.forEach((island, index) => {
    const item = items.get(island.key);
    if (item === undefined) return;
    const hash = hashKey(island.key);
    const angle =
      (index / rest.length) * Math.PI * 2 - Math.PI / 2 + ((hash % 100) / 100 - 0.5) * 0.35;
    const radius = 0.58 + (((hash >>> 8) % 100) / 100) * 0.22;
    items.set(island.key, {
      ...item,
      x: Math.cos(angle) * radius * RING_X,
      y: Math.sin(angle) * radius * RING_Y,
    });
  });

  const layout = [...items.values()];
  relax(layout, core.key);
  return layout;
}

/** Pushes overlapping coasts apart a little on every pass; the core stays put. */
function relax(layout: WorldLayoutItem[], fixedKey: string): void {
  for (let pass = 0; pass < RELAXATION_PASSES; pass += 1) {
    for (let left = 0; left < layout.length; left += 1) {
      for (let right = left + 1; right < layout.length; right += 1) {
        const a = layout[left];
        const b = layout[right];
        if (a === undefined || b === undefined) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distance = Math.hypot(dx, dy);
        const wanted = a.r + b.r + MIN_GAP;
        if (distance >= wanted) continue;
        const push = (wanted - distance) / 2;
        const ux = distance === 0 ? 1 : dx / distance;
        const uy = distance === 0 ? 0 : dy / distance;
        if (a.key !== fixedKey) {
          layout[left] = { ...a, x: a.x - ux * push, y: a.y - uy * push };
        }
        if (b.key !== fixedKey) {
          layout[right] = { ...b, x: b.x + ux * push, y: b.y + uy * push };
        }
      }
    }
  }
}
