/**
 * The workspace mirrors exactly one store field, the selected node, into the
 * `?node=` search param. Two effects share that param: hydration copies a
 * URL node into the store once the graph loads, and the sync writes store
 * changes back. Both run in the same commit, and the sync effect still sees
 * the selection from before hydration ran, so it must wait while a hydration
 * for the current URL is pending, whatever the stale selection is.
 *
 * Example (back button from node B to node A's URL is the same shape):
 * the store holds A, the URL moves to B, hydration records `view:B` as
 * pending and selects B. In that commit the sync still reads A; writing it
 * would put A back into the URL and drop B. It waits instead, and the next
 * commit (store B, URL B) settles and clears the pending key.
 *
 * When the workspace is not on the graph view (e.g. switched back to Summary
 * while the loaded graph and stale selection stay cached), sync also waits so
 * leaving Graph never writes `?view=graph&node=...` back over history.
 */

/** The pending-hydration key for one analysis address and URL node. */
export function selectionHydrationKey(viewId: string, nodeId: string): string {
  return `${viewId}:${nodeId}`;
}

/** `settled`: store and URL agree. `wait`: a hydration is landing. `write`: mirror the store. */
export type SelectionUrlSync = 'settled' | 'wait' | 'write';

export function selectionUrlSync(input: {
  readonly viewId: string;
  readonly activeView?: 'graph' | 'summary';
  readonly selectedNodeId: string | null;
  readonly urlNodeId: string | null;
  readonly pendingHydrateKey: string | null;
}): SelectionUrlSync {
  if (input.activeView === 'summary') return 'wait';
  if (input.selectedNodeId === input.urlNodeId) return 'settled';
  if (
    input.urlNodeId !== null &&
    input.pendingHydrateKey === selectionHydrationKey(input.viewId, input.urlNodeId)
  ) {
    return 'wait';
  }
  return 'write';
}
