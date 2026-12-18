import type { StoredGraphNode } from '@/api/contracts';
import type { ParsedGraph } from './data';
import { compareHubNodes, hubDegree } from './focus';
import { buildReverseImportIndex, computeBlastRadius, traceShortestPaths } from './trace';
import { communityAreaLabel } from './tree';

/**
 * Pure, bounded graph-insight selectors for the Summary hotspots view and the
 * Graph area legend. Reads strictly from the real loaded `ParsedGraph` — never
 * invents counts, and caps blast-radius candidate scans so 10,000-node graphs
 * resolve in milliseconds.
 */

export interface GraphHotspot {
  readonly nodeId: string;
  readonly label: string;
  readonly path: string;
  readonly community: number | undefined;
  readonly degree: number;
  readonly importsIn: number;
  readonly importsOut: number;
  readonly blastCount: number;
}

export interface CommunityAreaStat {
  readonly community: number;
  readonly label: string;
  readonly fileCount: number;
  readonly sharePct: number;
  readonly hubNodeId: string;
  readonly hubLabel: string;
}

export interface LongestChainSpotlight {
  readonly origin: StoredGraphNode;
  readonly target: StoredGraphNode;
  readonly depth: number;
  readonly affected: number;
  readonly chain: readonly StoredGraphNode[];
}

export interface GraphInsights {
  readonly totalFiles: number;
  readonly candidatesChecked: number;
  readonly totalImports: number;
  readonly totalLoc: number | null;
  readonly maxBlastRadius: number;
  readonly mostConnected: readonly GraphHotspot[];
  readonly largestBlastRadius: readonly GraphHotspot[];
  readonly areas: readonly CommunityAreaStat[];
  readonly longestChain: LongestChainSpotlight | null;
  readonly starterNode: StoredGraphNode | null;
}

const MAX_BLAST_CANDIDATES = 48;
const MAX_HUB_CANDIDATES = 16;
const TOP_HOTSPOTS = 6;

/** Computes real Summary hotspots, community areas, and deepest chain in bounded time. */
export function computeGraphInsights(graph: ParsedGraph): GraphInsights {
  const fileNodes = graph.nodes.filter((node) => node.attributes.kind === 'file');
  const totalFiles = fileNodes.length;

  let totalImports = 0;
  for (const edge of graph.edges) {
    if (edge.attributes.type === 'imports') totalImports += 1;
  }

  let locSum = 0;
  let hasLoc = false;
  for (const node of fileNodes) {
    const loc = node.attributes.metrics?.loc;
    if (typeof loc === 'number' && Number.isFinite(loc)) {
      locSum += loc;
      hasLoc = true;
    }
  }

  const byDegree = [...fileNodes].sort(compareHubNodes);
  const byIncoming = [...fileNodes].sort(
    (a, b) =>
      (b.attributes.importsIn ?? 0) - (a.attributes.importsIn ?? 0) || compareHubNodes(a, b),
  );

  // Bounded candidate set for blast-radius & deepest-chain discovery.
  const candidateIds = new Set<string>();
  const candidates: StoredGraphNode[] = [];
  const addCandidate = (node: StoredGraphNode): void => {
    if (candidateIds.has(node.key)) return;
    candidateIds.add(node.key);
    candidates.push(node);
  };
  for (const node of byIncoming.slice(0, MAX_BLAST_CANDIDATES)) addCandidate(node);
  for (const node of byDegree.slice(0, MAX_HUB_CANDIDATES)) addCandidate(node);

  const index = buildReverseImportIndex(graph);
  const blastCounts = new Map<string, number>();
  let longestChain: LongestChainSpotlight | null = null;

  for (const candidate of candidates) {
    const analysis = computeBlastRadius(graph, candidate.key, Number.POSITIVE_INFINITY, index);
    const affected = Math.max(0, analysis.depths.size - analysis.seedIds.size);
    blastCounts.set(candidate.key, affected);

    if (analysis.maxDepth >= 2 && analysis.deepestNode !== null) {
      const isBetter =
        longestChain === null ||
        analysis.maxDepth > longestChain.depth ||
        (analysis.maxDepth === longestChain.depth && affected > longestChain.affected);

      if (isBetter) {
        const paths = traceShortestPaths(graph, analysis, analysis.deepestNode.key, 1);
        const firstPath = paths[0];
        if (firstPath !== undefined && firstPath.length >= 3) {
          const chainNodes = firstPath
            .map((id) => index.byKey.get(id))
            .filter((n): n is StoredGraphNode => n !== undefined);
          if (chainNodes.length >= 3) {
            longestChain = {
              origin: candidate,
              target: analysis.deepestNode,
              depth: analysis.maxDepth,
              affected,
              chain: chainNodes,
            };
          }
        }
      }
    }
  }

  const toHotspot = (node: StoredGraphNode): GraphHotspot => ({
    nodeId: node.key,
    label: node.attributes.label,
    path: node.attributes.path,
    community: node.attributes.community,
    degree: hubDegree(node),
    importsIn: node.attributes.importsIn ?? 0,
    importsOut: node.attributes.importsOut ?? 0,
    blastCount: blastCounts.get(node.key) ?? 0,
  });

  const mostConnected = byDegree.slice(0, TOP_HOTSPOTS).map(toHotspot);

  const largestBlastRadius = [...candidates]
    .sort(
      (a, b) =>
        (blastCounts.get(b.key) ?? 0) - (blastCounts.get(a.key) ?? 0) ||
        (b.attributes.importsIn ?? 0) - (a.attributes.importsIn ?? 0) ||
        compareHubNodes(a, b),
    )
    .filter((node) => (blastCounts.get(node.key) ?? 0) > 0)
    .slice(0, TOP_HOTSPOTS)
    .map(toHotspot);

  const maxBlastRadius = largestBlastRadius[0]?.blastCount ?? 0;

  // Community area breakdown with human-readable directory labels (deduplicated).
  const byCommunity = new Map<number, StoredGraphNode[]>();
  for (const node of fileNodes) {
    const community = node.attributes.community;
    if (community === undefined) continue;
    const list = byCommunity.get(community) ?? [];
    list.push(node);
    byCommunity.set(community, list);
  }

  const rawAreas = [...byCommunity.entries()]
    .map(([community, members]) => {
      const sortedMembers = [...members].sort(compareHubNodes);
      const hub = sortedMembers[0];
      return {
        community,
        rawLabel: communityAreaLabel(community, members),
        fileCount: members.length,
        sharePct: totalFiles === 0 ? 0 : (members.length / totalFiles) * 100,
        hubNodeId: hub?.key ?? '',
        hubLabel: hub?.attributes.label ?? '',
      };
    })
    .sort((a, b) => b.fileCount - a.fileCount || a.community - b.community);

  const labelCounts = new Map<string, number>();
  for (const area of rawAreas) {
    labelCounts.set(area.rawLabel, (labelCounts.get(area.rawLabel) ?? 0) + 1);
  }

  const areas: CommunityAreaStat[] = rawAreas.map((area) => ({
    community: area.community,
    label:
      (labelCounts.get(area.rawLabel) ?? 0) > 1 && !area.rawLabel.startsWith('Community ')
        ? `${area.rawLabel} #${area.community}`
        : area.rawLabel,
    fileCount: area.fileCount,
    sharePct: area.sharePct,
    hubNodeId: area.hubNodeId,
    hubLabel: area.hubLabel,
  }));

  const starterNode = byDegree[0] ?? graph.nodes[0] ?? null;

  return {
    totalFiles,
    candidatesChecked: candidates.length,
    totalImports,
    totalLoc: hasLoc ? locSum : null,
    maxBlastRadius,
    mostConnected,
    largestBlastRadius,
    areas,
    longestChain,
    starterNode,
  };
}
