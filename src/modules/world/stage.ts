import type { ParseResult } from '@openuidev/react-lang';
import type { WorldIsland, WorldView } from '@/api/contracts';
import { WORLD_SCENE_SUMMARY, type WorldScene } from './engine';

/**
 * Stage directions: the part of an `Answer program` that tells the World what
 * to show. The model names a subject, never a coordinate; this module resolves
 * the name against the stored `World` and turns the directions into the scene
 * the engine paints. Everything here is pure and reads only the `World`.
 */

/** How many Islands a `largest` direction lights. */
export const WORLD_LARGEST_ISLANDS = 3;

export type WorldFocusDirection = 'dependents' | 'dependencies' | 'largest' | 'island';

export interface WorldFocus {
  readonly kind: 'focus';
  /** The Island name the model wrote, resolved loosely against the World. */
  readonly subject: string;
  readonly direction: WorldFocusDirection;
}

export interface WorldHaze {
  readonly kind: 'haze';
  readonly what: 'diagnostics';
}

export type WorldStageDirection = WorldFocus | WorldHaze;

/** The resolved scene, the label badges it implies and the names that missed. */
export interface WorldStage {
  /** False when the program carries no usable stage direction. */
  readonly directed: boolean;
  readonly scene: WorldScene;
  /** Badge text per Island key, derived from the same facts as the cards. */
  readonly badges: ReadonlyMap<string, string>;
  /** Focus subjects that match no Island; the card says so. */
  readonly misses: readonly string[];
}

const FOCUS_DIRECTIONS: Readonly<Record<WorldFocusDirection, true>> = {
  dependents: true,
  dependencies: true,
  largest: true,
  island: true,
};

/**
 * Finds an Island by a loosely written name: exact key, label or path first,
 * then a path's last segment, then a case-insensitive partial name. Ties go to
 * the longer label so `mini` finds `@zod/mini` rather than a shorter match.
 */
export function findIslandLoose(world: WorldView, name: string): WorldIsland | undefined {
  const wanted = name.trim().toLowerCase();
  if (wanted.length === 0) return undefined;

  const byKey = world.islands.find((island) => island.key.toLowerCase() === wanted);
  if (byKey !== undefined) return byKey;
  const byLabel = world.islands.find((island) => island.label.toLowerCase() === wanted);
  if (byLabel !== undefined) return byLabel;
  const byPath = world.islands.find((island) => island.path.toLowerCase() === wanted);
  if (byPath !== undefined) return byPath;

  const segment = lastSegment(wanted);
  const ranked = [...world.islands].sort(
    (left, right) => right.label.length - left.label.length || left.key.localeCompare(right.key),
  );
  const bySegment = ranked.find(
    (island) =>
      island.label.toLowerCase() === segment || lastSegment(island.path)?.toLowerCase() === segment,
  );
  if (bySegment !== undefined) return bySegment;

  return ranked.find((island) => {
    const label = island.label.toLowerCase();
    const path = island.path.toLowerCase();
    return label.includes(wanted) || wanted.includes(label) || path.includes(wanted);
  });
}

/**
 * Turns the stage directions of one `Answer program` into the scene it directs.
 * A direction that matches no Island is reported in `misses` and leaves the
 * camera still; no usable direction at all returns `base` unchanged.
 */
export function resolveStage(
  world: WorldView,
  directions: readonly WorldStageDirection[],
  base: WorldScene = WORLD_SCENE_SUMMARY,
): WorldStage {
  if (directions.length === 0) {
    return { directed: false, scene: base, badges: new Map(), misses: [] };
  }

  const focus = new Set<string>();
  const fog = new Set<string>();
  const litBridges = new Set<number>();
  const badges = new Map<string, string>();
  const misses: string[] = [];
  let dim = false;
  let directed = false;

  for (const direction of directions) {
    if (direction.kind === 'haze') {
      let hazed = false;
      for (const entry of world.diagnosticsByIsland) {
        if (entry.count === 0) continue;
        hazed = true;
        focus.add(entry.island);
        fog.add(entry.island);
        badges.set(entry.island, countLabel(entry.count, 'issue'));
      }
      if (hazed) {
        directed = true;
        dim = true;
      }
      continue;
    }

    const { subject, direction: kind } = direction;
    if (kind === 'largest') {
      const largest = [...world.islands]
        .sort((left, right) => right.files - left.files || left.key.localeCompare(right.key))
        .slice(0, WORLD_LARGEST_ISLANDS);
      if (largest.length === 0) continue;
      directed = true;
      dim = true;
      for (const island of largest) {
        focus.add(island.key);
        badges.set(island.key, countLabel(island.files, 'file'));
      }
      continue;
    }

    const island = findIslandLoose(world, subject);
    if (island === undefined) {
      misses.push(subject.trim());
      continue;
    }

    directed = true;
    focus.add(island.key);
    dim = true;

    if (kind === 'island') {
      badges.set(island.key, countLabel(island.files, 'file'));
      continue;
    }

    // The Bridges into (dependents) or out of (dependencies) the Island. Their
    // indices light the accent lanes; their partners are the other lit Islands.
    const partners: WorldIsland[] = [];
    world.bridges.forEach((bridge, index) => {
      const partnerKey =
        kind === 'dependents'
          ? bridge.to === island.key
            ? bridge.from
            : undefined
          : bridge.from === island.key
            ? bridge.to
            : undefined;
      if (partnerKey === undefined) return;
      litBridges.add(index);
      focus.add(partnerKey);
      const partner = world.islands.find((entry) => entry.key === partnerKey);
      if (partner !== undefined) partners.push(partner);
    });

    if (kind === 'dependents') {
      badges.set(island.key, countLabel(partners.length, 'dependent'));
      for (const partner of partners) badges.set(partner.key, 'depends');
    } else {
      badges.set(island.key, countLabel(partners.length, 'dependency', 'dependencies'));
      for (const partner of partners) badges.set(partner.key, 'used');
    }
  }

  if (!directed) {
    return { directed: false, scene: base, badges: new Map(), misses };
  }

  return {
    directed: true,
    scene: { focus, dim: dim && focus.size > 0, fog, litBridges },
    badges,
    misses,
  };
}

/**
 * Reads the stage directions from the Renderer's parsed program. The parser
 * drops unknown components and required props that break the schema; optional
 * props that fail validation (for example an invalid direction) are stripped
 * from the tree but recorded as errors, so those nodes are dropped here too.
 */
export function stageDirectionsFromResult(result: ParseResult | null): WorldStageDirection[] {
  const directions: WorldStageDirection[] = [];
  const root: unknown = result?.root ?? null;
  if (!isElementNode(root)) return directions;

  const statements = new Set<string>();
  const components = new Set<string>();
  for (const error of result?.meta.errors ?? []) {
    if (error.severity === 'warning') continue;
    if (typeof error.statementId === 'string') statements.add(error.statementId);
    else components.add(error.component);
  }

  walk(root, directions, { statements, components });
  return directions;
}

interface InvalidNodes {
  readonly statements: ReadonlySet<string>;
  readonly components: ReadonlySet<string>;
}

function walk(
  node: ElementNodeLike,
  directions: WorldStageDirection[],
  invalid: InvalidNodes,
): void {
  if (node.partial !== true && isStageNode(node, invalid)) {
    if (node.typeName === 'Focus') {
      const subject = node.props.subject;
      const rawDirection = node.props.direction;
      if (typeof subject === 'string' && subject.trim().length > 0) {
        const direction = readFocusDirection(rawDirection, subject);
        if (direction !== undefined) directions.push({ kind: 'focus', subject, direction });
      }
    } else if (node.props.what === 'diagnostics') {
      directions.push({ kind: 'haze', what: 'diagnostics' });
    }
  }

  for (const value of Object.values(node.props)) walkValue(value, directions, invalid);
}

function walkValue(value: unknown, directions: WorldStageDirection[], invalid: InvalidNodes): void {
  if (Array.isArray(value)) {
    for (const entry of value) walkValue(entry, directions, invalid);
    return;
  }
  if (isElementNode(value)) walk(value, directions, invalid);
}

function isStageNode(node: ElementNodeLike, invalid: InvalidNodes): boolean {
  if (node.typeName !== 'Focus' && node.typeName !== 'Haze') return false;
  if (node.statementId !== undefined && invalid.statements.has(node.statementId)) return false;
  return !invalid.components.has(node.typeName);
}

interface ElementNodeLike {
  readonly type: 'element';
  readonly typeName: string;
  readonly props: Record<string, unknown>;
  readonly partial?: boolean;
  readonly statementId?: string;
}

function isElementNode(value: unknown): value is ElementNodeLike {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { type?: unknown; typeName?: unknown; props?: unknown };
  return (
    candidate.type === 'element' &&
    typeof candidate.typeName === 'string' &&
    typeof candidate.props === 'object' &&
    candidate.props !== null
  );
}

function readFocusDirection(raw: unknown, subject: string): WorldFocusDirection | undefined {
  if (typeof raw === 'string') {
    return Object.hasOwn(FOCUS_DIRECTIONS, raw) ? (raw as WorldFocusDirection) : undefined;
  }
  if (raw === undefined || raw === null) {
    // A bare `Focus("largest")` is the size question; anything else is one Island.
    return subject.trim().toLowerCase() === 'largest' ? 'largest' : 'island';
  }
  return undefined;
}

function lastSegment(path: string): string | undefined {
  const trimmed = path.replace(/\/+$/, '');
  if (trimmed.length === 0) return undefined;
  const slash = trimmed.lastIndexOf('/');
  return (slash === -1 ? trimmed : trimmed.slice(slash + 1)) || undefined;
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}
