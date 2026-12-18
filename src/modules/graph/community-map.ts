import type { StoredGraphNode } from '@/api/contracts';
import type { ParsedGraph, RingCoordinate } from './data';
import { compareHubNodes } from './focus';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const MAX_GROUPS = 32;
interface Disk extends RingCoordinate {
  radius: number;
}

/** Pack the biggest communities first. Limit tangent searches to the largest
 * groups so repositories with thousands of isolated files stay responsive. */
function placeDisk(radius: number, placed: readonly Disk[]): Disk {
  if (!placed.length) return { x: 0, y: 0, radius };
  let best: Disk | undefined;
  let cost = Infinity;
  for (const disk of placed) {
    for (let step = 0; step < 40; step++) {
      const angle = (step * Math.PI) / 20;
      const x = disk.x + (radius + disk.radius) * Math.cos(angle);
      const y = disk.y + (radius + disk.radius) * Math.sin(angle);
      const score = x * x * 0.58 + y * y;
      if (
        score >= cost ||
        placed.some((d) => (x - d.x) ** 2 + (y - d.y) ** 2 < (radius + d.radius) ** 2 - 1e-5)
      )
        continue;
      cost = score;
      best = { x, y, radius };
    }
  }
  return best ?? { x: Math.max(...placed.map((d) => d.x + d.radius)) + radius, y: 0, radius };
}

/** Stable graph positions, with connected files at each community's center.
 * Preserve the exact nodes and edges. Tiny communities share the outer space. */
export function communityMap(nodes: readonly StoredGraphNode[]): Map<string, RingCoordinate> {
  const groups = new Map<number, StoredGraphNode[]>();
  const peripheral: StoredGraphNode[] = [];
  const structure: StoredGraphNode[] = [];
  for (const n of nodes) {
    const { kind, community } = n.attributes;
    if (kind !== 'file') {
      structure.push(n);
      continue;
    }
    if (community === undefined) {
      peripheral.push(n);
      continue;
    }
    const members = groups.get(community) ?? [];
    members.push(n);
    groups.set(community, members);
  }
  const placed: Disk[] = [];
  const result = new Map<string, RingCoordinate>();
  for (const members of [...groups.values()].sort((a, b) => b.length - a.length)) {
    if (members.length < 3 || placed.length >= MAX_GROUPS) {
      peripheral.push(...members);
      continue;
    }
    const disk = placeDisk(Math.sqrt(members.length) + 1.5, placed);
    placed.push(disk);
    members.sort(compareHubNodes).forEach((n, i) => {
      const angle = i * GOLDEN_ANGLE;
      const r = i === 0 ? 0 : Math.sqrt(i + 1.8);
      result.set(n.key, { x: disk.x + r * Math.cos(angle), y: disk.y + r * Math.sin(angle) });
    });
  }
  // Fill gaps between clusters with sparse files before adding outer rings.
  let cursor = 0;
  for (const n of [
    ...peripheral,
    ...structure.sort(
      (a, b) => Number(b.attributes.kind === 'package') - Number(a.attributes.kind === 'package'),
    ),
  ]) {
    let x: number, y: number;
    do {
      const r = Math.sqrt(++cursor);
      x = 1.2 * r * Math.cos(cursor * GOLDEN_ANGLE);
      y = 0.88 * r * Math.sin(cursor * GOLDEN_ANGLE);
    } while (placed.some((d) => (x - d.x) ** 2 + (y - d.y) ** 2 < d.radius ** 2));
    result.set(n.key, { x, y });
  }
  return result;
}

/** Keep one landmark per sizeable cluster, even when many hubs share a filename. */
export function mapLandmarks(graph: ParsedGraph): Map<string, string> {
  const hubs = new Map<number, StoredGraphNode>();
  const counts = new Map<number, number>();
  for (const node of graph.nodes) {
    const { community, kind } = node.attributes;
    if (kind !== 'file' || community === undefined) continue;
    counts.set(community, (counts.get(community) ?? 0) + 1);
    const best = hubs.get(community);
    if (!best || compareHubNodes(node, best) < 0) hubs.set(community, node);
  }
  const result = new Map<string, string>();
  for (const [community, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    const hub = hubs.get(community);
    if (count < 6 || !hub) continue;
    const { path, label } = hub.attributes;
    result.set(hub.key, /^index[.]/.test(label) ? path.split('/').slice(-2).join('/') : label);
  }
  return result;
}

/** In a busy neighborhood, emphasize a few strong links on each side.
 * Keep the rest visible in low contrast until Neighbors is requested. */
export function prominentLinks(
  ids: ReadonlySet<string>,
  nodes: ReadonlyMap<string, StoredGraphNode>,
): ReadonlySet<string> {
  if (ids.size <= 8) return ids;
  const sorted = [...ids]
    .map((id) => nodes.get(id))
    .filter((node): node is StoredGraphNode => node !== undefined)
    .sort(compareHubNodes);
  return new Set(sorted.slice(0, 6).map((node) => node.key));
}

/** Keep dependencies to the left and importers to the right. A reciprocal
 * import has one position, with both directed edges preserved. */
export function neighborMap(
  center: string,
  imported: readonly string[],
  importers: readonly string[],
): Map<string, RingCoordinate> {
  const result = new Map<string, RingCoordinate>([[center, { x: 0, y: 0 }]]);
  const place = (ids: readonly string[], side: number) => {
    const keys = [...new Set(ids)].filter((key) => !result.has(key));
    const rows = Math.max(8, Math.ceil(Math.sqrt(keys.length) * 1.65));
    const columns = Math.ceil(keys.length / rows);
    keys.forEach((key, i) => {
      const col = Math.floor(i / rows);
      const count = Math.min(rows, keys.length - col * rows);
      const offset = (i % rows) - (count - 1) / 2;
      result.set(key, {
        x: side * (70 + col * 42 + Math.abs(offset) * 2),
        y: offset * Math.min(32, 190 / rows) * Math.max(1, columns / 3),
      });
    });
  };
  place(imported, -1);
  place(importers, 1);
  return result;
}
