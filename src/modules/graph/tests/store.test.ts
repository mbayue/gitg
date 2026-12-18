import { beforeEach, describe, expect, it } from 'bun:test';
import { useGraphUiStore } from '@/modules/graph';

describe('useGraphUiStore toggleCommunity', () => {
  beforeEach(() => {
    useGraphUiStore.getState().reset();
  });

  it('prevents turning off the locked community while allowing re-enabling it', () => {
    useGraphUiStore.getState().toggleCommunity(1, [0, 1, 2], 1);
    expect(useGraphUiStore.getState().activeCommunities).toBeNull();

    useGraphUiStore.getState().setActiveCommunities([0, 1]);
    useGraphUiStore.getState().toggleCommunity(1, [0, 1, 2], 1);
    expect(useGraphUiStore.getState().activeCommunities).toEqual([0, 1]);

    useGraphUiStore.getState().setActiveCommunities([0]);
    useGraphUiStore.getState().toggleCommunity(1, [0, 1, 2], 1);
    expect(useGraphUiStore.getState().activeCommunities).toEqual([0, 1]);
  });

  it('drops stale community IDs instead of clearing the filter prematurely', () => {
    useGraphUiStore.getState().setActiveCommunities([0, 99]);
    useGraphUiStore.getState().toggleCommunity(1, [0, 1, 2]);
    expect(useGraphUiStore.getState().activeCommunities).toEqual([0, 1]);

    useGraphUiStore.getState().toggleCommunity(2, [0, 1, 2]);
    expect(useGraphUiStore.getState().activeCommunities).toBeNull();
  });

  it('retains closed nodes in recently inspected history across deselection', () => {
    const store = useGraphUiStore.getState();
    store.selectNode('a');
    store.selectNode(null);
    expect(useGraphUiStore.getState().historyIds).toEqual(['a']);

    useGraphUiStore.getState().selectNode('b');
    expect(useGraphUiStore.getState().historyIds).toEqual(['a']);

    useGraphUiStore.getState().selectNode(null);
    expect(useGraphUiStore.getState().historyIds).toEqual(['b', 'a']);
  });
});
