/**
 * How high the sun (light) or moon (dark) sits: `0` near the horizon, `1` high
 * in the sky. Analysis progress nudges it as stages complete. Decoration only:
 * it never replaces the real progress indicator, and nothing reads it back as
 * state.
 */
export const DEFAULT_SKY_LIFT = 0.55;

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
