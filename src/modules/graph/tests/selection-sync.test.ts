import { describe, expect, it } from 'bun:test';
import { selectionHydrationKey, selectionUrlSync } from '@/modules/graph';

const VIEW = 'analysis-1';

describe('selection URL sync', () => {
  it('settles when the store and the URL agree', () => {
    expect(
      selectionUrlSync({
        viewId: VIEW,
        selectedNodeId: 'file-b',
        urlNodeId: 'file-b',
        pendingHydrateKey: selectionHydrationKey(VIEW, 'file-b'),
      }),
    ).toBe('settled');
  });

  it('waits on a pending hydration from an empty selection (shared link)', () => {
    expect(
      selectionUrlSync({
        viewId: VIEW,
        selectedNodeId: null,
        urlNodeId: 'file-a',
        pendingHydrateKey: selectionHydrationKey(VIEW, 'file-a'),
      }),
    ).toBe('wait');
  });

  it('waits on a pending hydration while the stale node A is still selected (A -> B)', () => {
    // The URL moved from A to B; hydration selected B, but the sync effect in
    // the same commit still reads A. Writing would put A back into the URL.
    expect(
      selectionUrlSync({
        viewId: VIEW,
        selectedNodeId: 'file-a',
        urlNodeId: 'file-b',
        pendingHydrateKey: selectionHydrationKey(VIEW, 'file-b'),
      }),
    ).toBe('wait');
  });

  it('writes the store selection when no hydration is pending for this URL', () => {
    expect(
      selectionUrlSync({
        viewId: VIEW,
        selectedNodeId: 'file-c',
        urlNodeId: 'file-b',
        pendingHydrateKey: null,
      }),
    ).toBe('write');
    expect(
      selectionUrlSync({
        viewId: VIEW,
        selectedNodeId: null,
        urlNodeId: 'file-b',
        pendingHydrateKey: selectionHydrationKey('other-analysis', 'file-b'),
      }),
    ).toBe('write');
    expect(
      selectionUrlSync({
        viewId: VIEW,
        selectedNodeId: 'file-a',
        urlNodeId: null,
        pendingHydrateKey: null,
      }),
    ).toBe('write');
  });

  it('waits while on summary so a stale graph selection never rewrites the URL', () => {
    expect(
      selectionUrlSync({
        viewId: VIEW,
        activeView: 'summary',
        selectedNodeId: 'file-a',
        urlNodeId: null,
        pendingHydrateKey: null,
      }),
    ).toBe('wait');
  });
});
