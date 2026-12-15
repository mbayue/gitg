import { describe, expect, it } from 'bun:test';
import { resolveSheetDragDetent, resolveSheetFlickDetent } from '@/modules/graph';

describe('mobile sheet drag and flick', () => {
  it('snaps on pointer move when dragged past 36px in either direction', () => {
    expect(resolveSheetDragDetent(-37)).toBe('expanded');
    expect(resolveSheetDragDetent(37)).toBe('peek');
    expect(resolveSheetDragDetent(-36)).toBeNull();
    expect(resolveSheetDragDetent(36)).toBeNull();
  });

  it('snaps on pointer up when flick velocity exceeds 0.11 px/ms', () => {
    // 20px in 100ms = 0.20 px/ms > 0.11 px/ms
    expect(resolveSheetFlickDetent(-20, 100)).toBe('expanded');
    expect(resolveSheetFlickDetent(20, 100)).toBe('peek');
  });

  it('ignores slow drags below the distance threshold and micro-jitter flicks', () => {
    // 20px in 300ms = 0.067 px/ms <= 0.11 px/ms
    expect(resolveSheetFlickDetent(-20, 300)).toBeNull();
    // 6px in 10ms = 0.6 px/ms, but below 8px micro-jitter floor
    expect(resolveSheetFlickDetent(-6, 10)).toBeNull();
  });
});
