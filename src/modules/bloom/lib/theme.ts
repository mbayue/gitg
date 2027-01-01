import type { BloomTheme } from './draw';

/** Reads the `--bloom-*` tokens that apply to an element. */
export function readTheme(element: HTMLElement, dark: boolean): BloomTheme {
  const styles = getComputedStyle(element);
  const token = (name: string): string => styles.getPropertyValue(`--bloom-${name}`).trim();
  return {
    dark,
    paper: token('bg'),
    ink: token('ink'),
    seed: token('seed'),
    incoming: token('in'),
    outgoing: token('out'),
    stem: token('stem'),
    leaf: token('leaf'),
    fallen: token('fallen'),
  };
}
