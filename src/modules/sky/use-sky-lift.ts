import { useEffect } from 'react';
import { setSkyLift } from './lift';

/**
 * Sets the decoration-only sky lift for the mounted screen and follows it when
 * the value changes. The sky reads the lift through its own signal; the screen
 * never renders it or treats it as progress.
 */
export function useSkyLift(value: number): void {
  useEffect(() => {
    setSkyLift(value);
  }, [value]);
}
