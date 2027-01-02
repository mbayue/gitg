/** Left, top, right, bottom. */
export type Box = readonly [number, number, number, number];

/** A long path by its end, which says more than its start. */
export function endOfPath(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut <= 0 ? path : `…${path.slice(cut)}`;
}

/** Whether the line from one point to another goes through a box. */
export function isCrossed(
  [left, top, right, bottom]: Box,
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  margin: number,
): boolean {
  let enter = 0;
  let leave = 1;
  for (const [at, way, low, high] of [
    [from.x, to.x - from.x, left - margin, right + margin],
    [from.y, to.y - from.y, top - margin, bottom + margin],
  ] as const) {
    if (Math.abs(way) < 1e-6) {
      if (at < low || at > high) return false;
      continue;
    }
    const a = (low - at) / way;
    const b = (high - at) / way;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter <= leave;
}
