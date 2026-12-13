import type { FocusGraphDirection } from '@/modules/graph';

export type { FocusGraphDirection };

/**
 * Pre-registered graph extension points (root slice G1, Spec #67): the
 * `FocusGraph` stage direction and the four graph-backed tables defined in
 * `graph-parts.tsx` and registered in `library.tsx` (slice G4, #71), which
 * also regenerates `shared/answer-library.spec.ts`.
 */
export const GRAPH_ANSWER_COMPONENT_NAMES = [
  'FocusGraph',
  'HubFilesTable',
  'BlastRadiusTable',
  'CommunityTable',
  'FileKindBreakdown',
] as const;

export type GraphAnswerComponentName = (typeof GRAPH_ANSWER_COMPONENT_NAMES)[number];

/**
 * One row-tap / stage-direction intent: focus the WebGL graph on a slice.
 * Carries no facts; the workspace resolves it through `resolveFocusGraph`
 * against the stored snapshot (ADR 0009).
 */
export interface GraphFocusRequest {
  readonly direction: FocusGraphDirection;
}
