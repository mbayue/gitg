/**
 * Legacy World island shapes retained for the committed `Answer` library
 * (`IslandTable`, `BridgeTable`, `FollowUps`) until the OpenUI component
 * slice replaces them with graph-backed tables. The Graph workspace passes
 * `world: null`, so these cards render their empty state; no server
 * projection feeds them any more.
 */

export interface WorldSubfolder {
  readonly path: string;
  readonly label: string;
  readonly files: number;
}

export interface WorldIsland {
  /** Stable key; positions were derived from it in the retired World. */
  readonly key: string;
  readonly label: string;
  readonly kind: 'package' | 'folder' | 'root' | 'kind' | 'other';
  readonly path: string;
  readonly files: number;
  readonly subfolders: WorldSubfolder[];
}

export interface WorldBridge {
  readonly from: string;
  readonly to: string;
  readonly weight: number;
}

export interface WorldDiagnosticCount {
  readonly island: string;
  readonly count: number;
}

export interface WorldView {
  readonly level: 'packages' | 'folders';
  readonly islands: WorldIsland[];
  readonly bridges: WorldBridge[];
  readonly diagnosticsByIsland: WorldDiagnosticCount[];
  readonly truncated: boolean;
}
