import { describe, expect, it } from 'bun:test';
import { type Box, endOfPath, isCrossed } from '@/modules/bloom';

describe('endOfPath', () => {
  it('keeps the last folder, and short names as they are', () => {
    expect(endOfPath('server/modules/analyses')).toBe('…/analyses');
    expect(endOfPath('server/modules, top level')).toBe('…/modules, top level');
    expect(endOfPath('e2e')).toBe('e2e');
  });
});

describe('isCrossed', () => {
  const box: Box = [10, 10, 30, 20];

  it('finds a petal that goes through a name, in any direction', () => {
    expect(isCrossed(box, { x: 0, y: 15 }, { x: 40, y: 15 }, 0)).toBe(true);
    expect(isCrossed(box, { x: 20, y: 0 }, { x: 20, y: 40 }, 0)).toBe(true);
    expect(isCrossed(box, { x: 0, y: 0 }, { x: 40, y: 30 }, 0)).toBe(true);
    expect(isCrossed(box, { x: 20, y: 15 }, { x: 20, y: 15 }, 0)).toBe(true);
  });

  it('leaves a name alone that a petal ends before, or passes by', () => {
    expect(isCrossed(box, { x: 0, y: 15 }, { x: 8, y: 15 }, 0)).toBe(false);
    expect(isCrossed(box, { x: 0, y: 25 }, { x: 40, y: 25 }, 0)).toBe(false);
    expect(isCrossed(box, { x: 0, y: 30 }, { x: 10, y: 21 }, 0)).toBe(false);
  });

  it('counts the width of the petal', () => {
    expect(isCrossed(box, { x: 0, y: 15 }, { x: 8, y: 15 }, 3)).toBe(true);
    expect(isCrossed(box, { x: 0, y: 25 }, { x: 40, y: 25 }, 6)).toBe(true);
  });
});
