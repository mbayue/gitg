/**
 * How high the sun (light) or moon (dark) sits: `0` near the horizon, `1` high
 * in the sky. Analysis progress nudges it as stages complete. Decoration only:
 * it never replaces the real progress indicator, and nothing reads it back as
 * state.
 */
export const DEFAULT_SKY_LIFT = 0.55;

/** The completed summary puts the sun or moon at the top of the sky. */
export const SKY_LIFT_COMPLETE = 1;

/** A running analysis never drops the body below this height. */
export const SKY_LIFT_MIN_PROGRESS = 0.1;

/**
 * The lift for a running analysis: its percentage with a small floor, so the
 * body never sits on the horizon while work is in progress.
 */
export function skyLiftForProgress(progress: number): number {
  if (!Number.isFinite(progress)) return SKY_LIFT_MIN_PROGRESS;
  return Math.min(SKY_LIFT_COMPLETE, Math.max(SKY_LIFT_MIN_PROGRESS, progress / 100));
}

let lift = DEFAULT_SKY_LIFT;
const listeners = new Set<(lift: number) => void>();

/** The lift a newly mounted sky should start from. */
export function currentSkyLift(): number {
  return lift;
}

/** Sets the body's height; out-of-range values are clamped, not rejected. */
export function setSkyLift(value: number): void {
  lift = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULT_SKY_LIFT;
  for (const listener of listeners) listener(lift);
}

/** Subscribes to lift changes; returns the unsubscribe function. */
export function onSkyLift(listener: (lift: number) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
