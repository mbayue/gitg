import { create } from 'zustand';

/**
 * Ephemeral graph interaction state (ADR 0006): selection, hover and the
 * active `FocusGraph` slice. Remote snapshots stay in TanStack Query and
 * shareable navigation state (`view`, later `node`/filters) in the router;
 * this store never persists and never holds graph data.
 */
export interface GraphUiState {
  readonly selectedNodeId: string | null;
  readonly hoveredNodeId: string | null;
  readonly focusedIds: readonly string[];
  readonly focusLabel: string | null;
  readonly selectNode: (nodeId: string | null) => void;
  readonly setHovered: (nodeId: string | null) => void;
  readonly setFocus: (ids: readonly string[], label: string | null) => void;
  readonly clearFocus: () => void;
  readonly reset: () => void;
}

export const useGraphUiStore = create<GraphUiState>()((set) => ({
  selectedNodeId: null,
  hoveredNodeId: null,
  focusedIds: [],
  focusLabel: null,
  selectNode: (nodeId) => set({ selectedNodeId: nodeId }),
  setHovered: (nodeId) => set({ hoveredNodeId: nodeId }),
  setFocus: (ids, label) => set({ focusedIds: [...ids], focusLabel: label }),
  clearFocus: () => set({ focusedIds: [], focusLabel: null }),
  reset: () => set({ selectedNodeId: null, hoveredNodeId: null, focusedIds: [], focusLabel: null }),
}));
