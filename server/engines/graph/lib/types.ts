import type { MultiDirectedGraph } from 'graphology';
import type { ParsedSnapshot } from '../../parser/index';

/** The file classes mirrored from the repositories classifier, kept local so the engine imports no module. */
export const GRAPH_FILE_CLASSES = [
  'entry',
  'source',
  'test',
  'config',
  'doc',
  'asset',
  'other',
] as const;

export type GraphFileClass = (typeof GRAPH_FILE_CLASSES)[number];

export type GraphNodeKind = 'repo' | 'folder' | 'file' | 'package';

export type GraphEdgeType = 'contains' | 'imports' | 'depends_on';

export type GraphDiagnosticCode = 'graph_nodes_capped' | 'graph_edges_capped';

export interface GraphDiagnostic {
  readonly path: string | null;
  readonly code: GraphDiagnosticCode;
  readonly message: string;
}

export interface GraphLimits {
  readonly maxNodes: number;
  readonly maxEdges: number;
}

/** One snapshot file the graph projects into a file node. */
export interface GraphEngineInputFile {
  readonly path: string;
  readonly size: number;
  readonly fileClass: GraphFileClass;
}

export interface GraphRepositoryIdentity {
  readonly owner: string;
  readonly name: string;
}

/** The manifest facts of one `Package` carried by a `package` node or the `repo` node. */
export interface GraphPackageDescriptor {
  readonly ecosystem: string;
  readonly manager: string;
  readonly name?: string;
  readonly manifestPath: string;
}

/** Everything a graph build needs: the file list plus the deterministic parse facts. */
export interface GraphBuildInput {
  readonly repository: GraphRepositoryIdentity;
  readonly files: readonly GraphEngineInputFile[];
  readonly parsed: ParsedSnapshot;
  /** Lowered caps for tests; production uses {@link MAX_GRAPH_NODES} and {@link MAX_GRAPH_EDGES}. */
  readonly limits?: Partial<GraphLimits>;
}

export interface GraphNodeAttributes extends Record<string, unknown> {
  readonly kind: GraphNodeKind;
  readonly path: string;
  readonly label: string;
  readonly fileClass?: GraphFileClass;
  readonly size?: number;
  readonly metrics?: {
    readonly path: string;
    readonly loc: number;
    readonly importCount: number;
    readonly exportCount: number;
    readonly complexityScore: number;
  };
  readonly importsIn?: number;
  readonly importsOut?: number;
  readonly externalImports?: number;
  readonly unresolvedImports?: number;
  readonly packages?: readonly GraphPackageDescriptor[];
  readonly dependencyCount?: number;
  readonly prodDependencyCount?: number;
  readonly devDependencyCount?: number;
  readonly community?: number;
}

export interface GraphEdgeAttributes extends Record<string, unknown> {
  readonly type: GraphEdgeType;
  readonly weight?: number;
  readonly typeOnly?: boolean;
}

export type Graph = MultiDirectedGraph<GraphNodeAttributes, GraphEdgeAttributes>;

export interface GraphBuildResult {
  /** The built graphology graph, ready for `export()` or blast radius traversal. */
  readonly graph: Graph;
  /** The canonical serialized graph produced by the final build phase. */
  readonly serialized: string;
  /** How many Louvain communities the file nodes belong to. */
  readonly communityCount: number;
  readonly truncated: boolean;
  readonly omittedNodes: number;
  readonly omittedEdges: number;
  readonly diagnostics: readonly GraphDiagnostic[];
}

export interface BlastRadiusOptions {
  /** Maximum number of import hops to follow (0 returns only the seed files). */
  readonly maxDepth?: number;
}
