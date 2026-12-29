import type { StoredGraphNode } from '@/api/contracts';
import {
  blastRadiusHops,
  compareHubNodes,
  containedFileIds,
  type ParsedGraph,
} from '@/modules/graph';

/**
 * Pure graph-fact selectors for the graph-backed `Answer component`s.
 *
 * Every row is read from the stored `ParsedGraph` snapshot the workspace
 * already loaded (ADR 0009): the model only picks a component and an
 * optional selector copied from the question, never a fact. A `null` graph
 * (still loading, or a surface with no graph) yields honest empty results
 * instead of invented rows.
 */

export const FILE_KINDS = ['entry', 'source', 'test', 'config', 'doc', 'asset', 'other'] as const;

export type FileKind = (typeof FILE_KINDS)[number];

/** The analyzer file class of one file node; unknown or missing classes read as `other`. */
export function normalizeFileClass(value: string | undefined): FileKind {
  return (FILE_KINDS as readonly string[]).includes(value ?? '') ? (value as FileKind) : 'other';
}

function complexityOf(node: StoredGraphNode): number | undefined {
  return node.attributes.metrics?.complexityScore;
}

/** The hub ranking `FocusGraph("hubs")` uses, so the table and the graph agree. */
const byDegreeThenKey = compareHubNodes;

function filesOf(graph: ParsedGraph | null): StoredGraphNode[] {
  if (graph === null) return [];
  return graph.nodes.filter((node) => node.attributes.kind === 'file');
}

/**
 * Finds one node loosely by key, path, label or package name, copied from
 * the question. Exact matches win over substring matches, so a name the
 * person typed loosely still lands on the node they meant. An exact,
 * case-sensitive path wins over a case-folded one, so a path gitg bound
 * from a selection (`readme.md`) never lands on its case twin (`README.md`).
 */
export function findGraphNode(
  graph: ParsedGraph | null,
  target: string | undefined,
): StoredGraphNode | undefined {
  const exact = (target ?? '').trim();
  const wanted = exact.toLowerCase();
  if (graph === null || wanted.length === 0) return undefined;
  const nodes = graph.nodes;
  return (
    nodes.find((node) => node.key === exact) ??
    nodes.find((node) => node.attributes.path === exact) ??
    nodes.find((node) => node.attributes.path.toLowerCase() === wanted) ??
    nodes.find((node) => node.attributes.label.toLowerCase() === wanted) ??
    nodes.find((node) =>
      (node.attributes.packages ?? []).some((pkg) => (pkg.name ?? '').toLowerCase() === wanted),
    ) ??
    nodes.find((node) => node.attributes.path.toLowerCase().includes(wanted)) ??
    nodes.find((node) => node.attributes.label.toLowerCase().includes(wanted)) ??
    nodes.find((node) => node.key.toLowerCase().includes(wanted))
  );
}

/** The single most-connected file: the default seed when no target was named. */
export function hubNode(graph: ParsedGraph | null): StoredGraphNode | undefined {
  return filesOf(graph).sort(byDegreeThenKey)[0];
}

export interface HubFileRow {
  readonly nodeId: string;
  readonly label: string;
  readonly path: string;
  readonly fileClass: FileKind;
  readonly importsIn: number;
  readonly importsOut: number;
  readonly community: number | undefined;
  readonly complexityScore: number | undefined;
}

/** File nodes ranked by import degree, most connected first. */
export function selectHubFiles(graph: ParsedGraph | null, limit?: number): HubFileRow[] {
  const files = filesOf(graph).sort(byDegreeThenKey);
  const bounded = limit === undefined ? files : files.slice(0, Math.max(1, Math.trunc(limit)));
  return bounded.map((node) => ({
    nodeId: node.key,
    label: node.attributes.label,
    path: node.attributes.path,
    fileClass: normalizeFileClass(node.attributes.fileClass),
    importsIn: node.attributes.importsIn ?? 0,
    importsOut: node.attributes.importsOut ?? 0,
    community: node.attributes.community,
    complexityScore: complexityOf(node),
  }));
}

export interface BlastRadiusSeed {
  readonly nodeId: string;
  readonly label: string;
  readonly path: string;
  readonly fileClass: FileKind;
}

export interface BlastRadiusRow {
  readonly nodeId: string;
  readonly label: string;
  readonly path: string;
  readonly fileClass: FileKind;
  /** Reverse-`imports` distance from the seed; the seed itself is never a row. */
  readonly hop: number;
  readonly community: number | undefined;
  readonly importsIn: number;
  readonly importsOut: number;
  readonly complexityScore: number | undefined;
}

export interface BlastRadiusResult {
  readonly seed: BlastRadiusSeed | null;
  readonly rows: readonly BlastRadiusRow[];
  /** Rows that exist before `limit` slicing, so a table never hides them silently. */
  readonly total: number;
  /** A named target matched no node. An omitted target seeds from the top hub instead. */
  readonly missingTarget: boolean;
}

/**
 * Impacted files grouped/ordered by hop depth: everything that directly or
 * transitively imports the seed (reverse `imports` walk), seed excluded. The
 * walk is the graph module's own, so the table and `FocusGraph` agree.
 */
export function selectBlastRadiusRows(
  graph: ParsedGraph | null,
  target?: string,
  maxDepth?: number,
  limit?: number,
): BlastRadiusResult {
  const named = target !== undefined && target.trim().length > 0;
  if (graph === null) {
    return { seed: null, rows: [], total: 0, missingTarget: named };
  }
  const seedNode = named ? findGraphNode(graph, target) : hubNode(graph);
  if (seedNode === undefined) {
    return { seed: null, rows: [], total: 0, missingTarget: named };
  }

  const seedIds = containedFileIds(graph, [seedNode.key]);
  const depthCap =
    maxDepth === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.trunc(maxDepth));
  const hops = blastRadiusHops(graph, [...seedIds], depthCap);
  const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
  const rows: BlastRadiusRow[] = [];
  for (const [nodeId, hop] of hops) {
    if (hop === 0) continue;
    const node = byKey.get(nodeId);
    if (node === undefined) continue;
    rows.push({
      nodeId: node.key,
      label: node.attributes.label,
      path: node.attributes.path,
      fileClass: normalizeFileClass(node.attributes.fileClass),
      hop,
      community: node.attributes.community,
      importsIn: node.attributes.importsIn ?? 0,
      importsOut: node.attributes.importsOut ?? 0,
      complexityScore: complexityOf(node),
    });
  }

  rows.sort(
    (left, right) =>
      left.hop - right.hop ||
      right.importsIn + right.importsOut - (left.importsIn + left.importsOut) ||
      (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0),
  );
  const bounded = limit === undefined ? rows : rows.slice(0, Math.max(1, Math.trunc(limit)));
  return {
    seed: {
      nodeId: seedNode.key,
      label: seedNode.attributes.label,
      path: seedNode.attributes.path,
      fileClass: normalizeFileClass(seedNode.attributes.fileClass),
    },
    rows: bounded,
    total: rows.length,
    missingTarget: false,
  };
}

export interface ImporterRow {
  readonly nodeId: string;
  readonly label: string;
  readonly path: string;
  readonly fileClass: FileKind;
  readonly community: number | undefined;
  readonly importsIn: number;
  readonly importsOut: number;
  readonly complexityScore: number | undefined;
}

export interface ImporterResult {
  readonly seed: BlastRadiusSeed | null;
  readonly rows: readonly ImporterRow[];
  /** Rows that exist before `limit` slicing, so a table never hides them silently. */
  readonly total: number;
  /** A named target matched no node. An omitted target reads as a miss too. */
  readonly missingTarget: boolean;
}

/**
 * The files that directly `import` the named file: hop one of the blast
 * radius, seeds excluded. The walk is `blastRadiusHops` at `maxDepth` 1 from
 * the same seeds as `selectBlastRadiusRows` (every file a named folder or
 * package contains), so importing a containing folder or package credits
 * the contained file, a folder target lists its files' importers, and both
 * views agree.
 */
export function selectImporterRows(
  graph: ParsedGraph | null,
  target?: string,
  limit?: number,
): ImporterResult {
  const named = target !== undefined && target.trim().length > 0;
  if (graph === null) {
    return { seed: null, rows: [], total: 0, missingTarget: named };
  }
  const seedNode = named ? findGraphNode(graph, target) : undefined;
  if (seedNode === undefined) {
    return { seed: null, rows: [], total: 0, missingTarget: named };
  }

  const hops = blastRadiusHops(graph, [...containedFileIds(graph, [seedNode.key])], 1);
  const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
  const rows: ImporterRow[] = [];
  for (const [nodeId, hop] of hops) {
    if (hop !== 1) continue;
    const node = byKey.get(nodeId);
    if (node === undefined) continue;
    rows.push({
      nodeId: node.key,
      label: node.attributes.label,
      path: node.attributes.path,
      fileClass: normalizeFileClass(node.attributes.fileClass),
      community: node.attributes.community,
      importsIn: node.attributes.importsIn ?? 0,
      importsOut: node.attributes.importsOut ?? 0,
      complexityScore: complexityOf(node),
    });
  }

  rows.sort(
    (left, right) =>
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0) ||
      (left.nodeId < right.nodeId ? -1 : 1),
  );
  const bounded = limit === undefined ? rows : rows.slice(0, Math.max(1, Math.trunc(limit)));
  return {
    seed: {
      nodeId: seedNode.key,
      label: seedNode.attributes.label,
      path: seedNode.attributes.path,
      fileClass: normalizeFileClass(seedNode.attributes.fileClass),
    },
    rows: bounded,
    total: rows.length,
    missingTarget: false,
  };
}

export interface CommunityRow {
  readonly community: number;
  readonly fileCount: number;
  readonly hubLabel: string;
  readonly hubNodeId: string;
  /** The most common file classes in the cluster, most frequent first. */
  readonly topFileClasses: readonly string[];
}

/** `Community` clusters of files, largest first, each with its hub file. */
export function selectCommunityRows(graph: ParsedGraph | null, limit?: number): CommunityRow[] {
  const groups = new Map<number, StoredGraphNode[]>();
  for (const node of filesOf(graph)) {
    const community = node.attributes.community;
    if (community === undefined) continue;
    const list = groups.get(community) ?? [];
    list.push(node);
    groups.set(community, list);
  }

  const rows: CommunityRow[] = [...groups.entries()].map(([community, members]) => {
    const hub = [...members].sort(byDegreeThenKey)[0];
    const classCounts = new Map<string, number>();
    for (const member of members) {
      const fileClass = normalizeFileClass(member.attributes.fileClass);
      classCounts.set(fileClass, (classCounts.get(fileClass) ?? 0) + 1);
    }
    const topFileClasses = [...classCounts.entries()]
      .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
      .slice(0, 3)
      .map(([fileClass]) => fileClass);
    return {
      community,
      fileCount: members.length,
      hubLabel: hub?.attributes.label ?? '',
      hubNodeId: hub?.key ?? '',
      topFileClasses,
    };
  });

  rows.sort((left, right) => right.fileCount - left.fileCount || left.community - right.community);
  return limit === undefined ? rows : rows.slice(0, Math.max(1, Math.trunc(limit)));
}

export interface FileKindRow {
  readonly fileClass: FileKind;
  readonly count: number;
  /** Whole-percent share of all files; the breakdown bar reads it. */
  readonly share: number;
}

/** File counts by file class, largest first. Only classes present are listed. */
export function selectFileKindBreakdown(graph: ParsedGraph | null): FileKindRow[] {
  const files = filesOf(graph);
  const counts = new Map<FileKind, number>();
  for (const node of files) {
    const fileClass = normalizeFileClass(node.attributes.fileClass);
    counts.set(fileClass, (counts.get(fileClass) ?? 0) + 1);
  }
  const total = files.length;
  return [...counts.entries()]
    .map(([fileClass, count]) => ({
      fileClass,
      count,
      share: total === 0 ? 0 : Math.round((count / total) * 100),
    }))
    .sort(
      (left, right) =>
        right.count - left.count ||
        FILE_KINDS.indexOf(left.fileClass) - FILE_KINDS.indexOf(right.fileClass),
    );
}
