/** The mutable header map on an Elysia request context. */
export interface MutableHeaders {
  headers: Record<string, string | number | undefined>;
}

function addVaryValue(parts: string[], seen: Set<string>, value: string): void {
  const trimmed = value.trim();
  if (trimmed.length === 0) return;
  const key = trimmed.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  parts.push(trimmed);
}

/**
 * Appends values to an existing `Vary` header without duplicates. The CORS
 * plugin writes `Vary: Origin` before routing, so a route that overwrites the
 * field would hide the origin from shared caches.
 */
export function appendVaryValue(
  existing: string | number | undefined,
  ...values: readonly string[]
): string {
  const parts: string[] = [];
  const seen = new Set<string>();

  if (typeof existing === 'string') {
    for (const part of existing.split(',')) addVaryValue(parts, seen, part);
  } else if (typeof existing === 'number') {
    addVaryValue(parts, seen, String(existing));
  }
  if (seen.has('*')) return '*';

  for (const value of values) {
    for (const part of value.split(',')) addVaryValue(parts, seen, part);
  }
  return seen.has('*') ? '*' : parts.join(', ');
}

/** Appends to `set.headers.vary` and returns the combined value. */
export function appendVary(set: MutableHeaders, ...values: readonly string[]): string {
  const combined = appendVaryValue(set.headers.vary, ...values);
  set.headers.vary = combined;
  return combined;
}
