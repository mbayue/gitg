import type { StoredGraphBody, StoredGraphEdge, StoredGraphNode } from '@/api/contracts';

/** A stored graph snapshot as the browser reads it. Pure: no DOM, no React. */
export interface ParsedGraph {
  readonly analysisId: string;
  readonly sha: string;
  readonly truncated: boolean;
  readonly nodes: readonly StoredGraphNode[];
  readonly edges: readonly StoredGraphEdge[];
}

export function parseGraphBody(body: StoredGraphBody): ParsedGraph {
  return {
    analysisId: body.analysisId,
    sha: body.sha,
    truncated: body.truncated,
    nodes: body.graph.nodes,
    edges: body.graph.edges,
  };
}

export function nodesByKey(
  nodes: readonly StoredGraphNode[],
): ReadonlyMap<string, StoredGraphNode> {
  return new Map(nodes.map((node) => [node.key, node]));
}
