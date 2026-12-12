import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_SKY_LIFT,
  onSkyLift,
  SKY_LIFT_COMPLETE,
  SKY_LIFT_MIN_PROGRESS,
  setSkyLift,
  skyLiftForProgress,
} from '@/modules/sky';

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

describe('analysis lift', () => {
  it('follows the percentage with a small floor and never overshoots the top', () => {
    expect(skyLiftForProgress(0)).toBe(SKY_LIFT_MIN_PROGRESS);
    expect(skyLiftForProgress(3)).toBe(SKY_LIFT_MIN_PROGRESS);
    expect(skyLiftForProgress(42)).toBe(0.42);
    expect(skyLiftForProgress(100)).toBe(SKY_LIFT_COMPLETE);
    expect(skyLiftForProgress(140)).toBe(SKY_LIFT_COMPLETE);
    expect(skyLiftForProgress(-1)).toBe(SKY_LIFT_MIN_PROGRESS);
    expect(skyLiftForProgress(Number.NaN)).toBe(SKY_LIFT_MIN_PROGRESS);
  });

  it('keeps the entry resting height and the completed top on the same scale', () => {
    expect(DEFAULT_SKY_LIFT).toBeGreaterThan(SKY_LIFT_MIN_PROGRESS);
    expect(DEFAULT_SKY_LIFT).toBeLessThan(SKY_LIFT_COMPLETE);
  });
});
