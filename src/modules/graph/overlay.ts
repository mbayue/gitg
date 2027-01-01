import type { StoredGraphNode } from '@/api/contracts';

/**
 * Pure helpers for what colours and narrows the files of a graph: their file
 * class, their stored complexity score, and the address parameter that names
 * the classes to show.
 */

/** The file classes, mirrored from the graph engine. */
export const GRAPH_FILE_CLASSES = [
  'entry',
  'source',
  'test',
  'config',
  'doc',
  'asset',
  'other',
] as const;

export type GraphFileClass = (typeof GRAPH_FILE_CLASSES)[number];

export const GRAPH_FILE_CLASS_LABELS: Record<GraphFileClass, string> = {
  entry: 'Entry',
  source: 'Source',
  test: 'Test',
  config: 'Config',
  doc: 'Doc',
  asset: 'Asset',
  other: 'Other',
};

export function isGraphFileClass(value: string): value is GraphFileClass {
  return (GRAPH_FILE_CLASSES as readonly string[]).includes(value);
}

/** Formats a raw file-class string into a user-facing label. */
export function formatFileClassLabel(fileClass: string): string {
  return isGraphFileClass(fileClass) ? GRAPH_FILE_CLASS_LABELS[fileClass] : fileClass;
}

/** The stored complexity score of a node, or `null` when it carries no `FileMetrics`. */
export function complexityScoreOf(node: StoredGraphNode): number | null {
  const score = node.attributes.metrics?.complexityScore;
  return typeof score === 'number' && Number.isFinite(score) && score >= 0 ? score : null;
}

function parseListParam(
  value: string | readonly string[] | undefined,
  allowed: readonly string[],
): string[] | undefined {
  const raw = value === undefined ? [] : typeof value === 'string' ? value.split(',') : [...value];
  const wanted = new Set(
    raw.map((entry) => entry.trim()).filter((entry) => allowed.includes(entry)),
  );
  if (wanted.size === 0) return undefined;
  // Canonical order regardless of input order, so shared links are stable.
  return allowed.filter((entry) => wanted.has(entry));
}

/** Parses the persisted `classes` param; `'all'` means every class, invalid/empty falls back to default. */
export function parseFileClassesParam(
  value: string | readonly string[] | undefined,
): readonly GraphFileClass[] | undefined {
  if (typeof value === 'string' && value.trim() === 'all') return [];
  if (Array.isArray(value) && value.length === 1 && value[0]?.trim() === 'all') return [];
  return parseListParam(value, GRAPH_FILE_CLASSES) as readonly GraphFileClass[] | undefined;
}
