import type { FocusGraphDirection } from '@/modules/graph';

export type { FocusGraphDirection };

/**
 * Pre-registered graph extension points (root slice G1, Spec #67): the
 * `FocusGraph` stage direction and the four graph-backed tables the fan-out
 * slices add. These names are intentionally NOT in `answerLibrary` or the
 * committed spec yet — the OpenUI component slice adds the `defineComponent`
 * definitions, wires them into `Stack`, and regenerates
 * `shared/answer-library.spec.ts`, so parallel slices never collide on the
 * library or the spec.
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
