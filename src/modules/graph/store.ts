import { create } from 'zustand';
import type { GraphScope, ImpactLayoutMode } from './trace';

/**
 * Ephemeral graph interaction state (ADR 0006): selection, hover, scope
 * (`all` / `near` / `impact`), blast-radius trace & layout, community area
 * filter, inspection history, and the active `FocusGraph` slice. Remote
 * snapshots stay in TanStack Query and shareable navigation state (`view`,
 * `node`, filters, `scope`, `trace`, `layout`) in the router; this store
 * never persists and never holds graph data.
 */

const MAX_HISTORY_ITEMS = 16;

export interface GraphUiState {
  readonly selectedNodeId: string | null;
  readonly hoveredNodeId: string | null;
  readonly focusedIds: readonly string[];
  readonly focusLabel: string | null;
  readonly scope: GraphScope;
  readonly impactLayout: ImpactLayoutMode;
  readonly tracedTargetId: string | null;
  readonly activePathIndex: number;
  /** `null` means every community is shown; otherwise only listed community ids stay visible. */
  readonly activeCommunities: readonly number[] | null;
  readonly historyIds: readonly string[];
  readonly selectNode: (nodeId: string | null) => void;
  readonly setHovered: (nodeId: string | null) => void;
  readonly setFocus: (ids: readonly string[], label: string | null) => void;
  readonly clearFocus: () => void;
  readonly setScope: (scope: GraphScope) => void;
  readonly setImpactLayout: (layout: ImpactLayoutMode) => void;
  readonly setTraceTarget: (targetId: string | null) => void;
  readonly setActivePathIndex: (index: number) => void;
  readonly setActiveCommunities: (communities: readonly number[] | null) => void;
  readonly toggleCommunity: (
    community: number,
    allCommunities: readonly number[],
    lockedCommunity?: number,
  ) => void;
  readonly clearHistory: () => void;
  readonly reset: () => void;
}

const INITIAL_STATE = {
  selectedNodeId: null,
  hoveredNodeId: null,
  focusedIds: [] as readonly string[],
  focusLabel: null,
  scope: 'all' as GraphScope,
  impactLayout: 'map' as ImpactLayoutMode,
  tracedTargetId: null,
  activePathIndex: 0,
  activeCommunities: null as readonly number[] | null,
  historyIds: [] as readonly string[],
};

export const useGraphUiStore = create<GraphUiState>()((set) => ({
  ...INITIAL_STATE,
  selectNode: (nodeId) =>
    set((state) => {
      if (nodeId === state.selectedNodeId) return state;
      const historyIds =
        state.selectedNodeId !== null
          ? [
              state.selectedNodeId,
              ...state.historyIds.filter((id) => id !== state.selectedNodeId && id !== nodeId),
            ].slice(0, MAX_HISTORY_ITEMS)
          : nodeId === null
            ? state.historyIds
            : state.historyIds.filter((id) => id !== nodeId);
      return {
        selectedNodeId: nodeId,
        tracedTargetId: null,
        activePathIndex: 0,
        scope: nodeId === null ? 'all' : state.scope,
        impactLayout: nodeId === null ? 'map' : state.impactLayout,
        historyIds,
      };
    }),
  setHovered: (nodeId) => set({ hoveredNodeId: nodeId }),
  setFocus: (ids, label) => set({ focusedIds: [...ids], focusLabel: label }),
  clearFocus: () => set({ focusedIds: [], focusLabel: null }),
  setScope: (scope) =>
    set((state) => ({
      scope,
      tracedTargetId: scope === 'impact' ? state.tracedTargetId : null,
      activePathIndex: 0,
      impactLayout: scope === 'impact' ? state.impactLayout : 'map',
    })),
  setImpactLayout: (impactLayout) => set({ impactLayout }),
  setTraceTarget: (tracedTargetId) =>
    set((state) => ({
      tracedTargetId,
      activePathIndex: 0,
      scope: tracedTargetId !== null ? 'impact' : state.scope,
    })),
  setActivePathIndex: (activePathIndex) => set({ activePathIndex }),
  setActiveCommunities: (activeCommunities) => set({ activeCommunities }),
  toggleCommunity: (community, allCommunities, lockedCommunity) =>
    set((state) => {
      const valid = new Set(allCommunities);
      const current = new Set(
        state.activeCommunities === null
          ? valid
          : state.activeCommunities.filter((id) => valid.has(id)),
      );
      if (current.has(community)) {
        if ((lockedCommunity !== undefined && community === lockedCommunity) || current.size <= 1) {
          return state;
        }
        current.delete(community);
      } else {
        current.add(community);
      }
      if (valid.size > 0 && current.size >= valid.size) {
        return { activeCommunities: null };
      }
      return { activeCommunities: [...current].sort((a, b) => a - b) };
    }),
  clearHistory: () => set({ historyIds: [] }),
  reset: () => set({ ...INITIAL_STATE }),
}));
