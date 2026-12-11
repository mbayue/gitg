import { describe, expect, it } from 'bun:test';
import { DEFAULT_SKY_LIFT, onSkyLift, setSkyLift } from '@/modules/sky';

describe('sky lift', () => {
  it('starts at the design reference height', () => {
    expect(DEFAULT_SKY_LIFT).toBe(0.55);
  });

  it('clamps to the sky instead of rejecting odd input', () => {
    const seen: number[] = [];
    const stop = onSkyLift((lift) => seen.push(lift));

    setSkyLift(4);
    setSkyLift(-2);
    setSkyLift(Number.NaN);
    stop();

    expect(seen).toEqual([1, 0, DEFAULT_SKY_LIFT]);
  });

  it('stops notifying after unsubscribe', () => {
    const seen: number[] = [];
    const stop = onSkyLift((lift) => seen.push(lift));
    stop();
    setSkyLift(0.8);

    expect(seen).toEqual([]);
  });
});
