import type { Transition } from 'motion/react';
import { useEffect, useState } from 'react';

/** Matches the design reference's easing and a 320 ms entrance. */
export const MOTION_EASE = [0.22, 1, 0.36, 1] as const;
export const MOTION_TRANSITION: Transition = { duration: 0.32, ease: MOTION_EASE };

/** `true` when the visitor asked for less motion. Pure, so it is testable. */
export function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
}

/** Follows the preference live, starting from its current value. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    const query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (query === undefined) return undefined;
    const onChange = (): void => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}
