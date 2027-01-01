import { diffLines } from 'diff';

/** Lines that are different in one spot of a file, between two that are the same. */
export interface LineChange {
  /** The first new line, counted from 1. Without new lines, the line the old ones were before. */
  readonly at: number;
  /** How many new lines there are. */
  readonly added: number;
  /** The old lines that are gone, without their line breaks. */
  readonly removed: readonly string[];
}

/** Two files with nearly nothing in common are not worth more time than this. */
const MAX_COMPARE_MS = 500;

/** The code viewer breaks a line at each of these, and Git only at the last one. */
const withPlainBreaks = (text: string): string => text.replace(/\r\n?/g, '\n');

/**
 * What is different between two texts, line by line, with as few changed lines as
 * possible, as `git diff` does. A line that only ends in another kind of line break is
 * the same line. `null` when too much is different to work it out.
 */
export function compareLines(before: string, after: string): readonly LineChange[] | null {
  const parts = diffLines(withPlainBreaks(before), withPlainBreaks(after), {
    timeout: MAX_COMPARE_MS,
  });
  if (parts === undefined) return null;
  const changes: LineChange[] = [];
  let line = 1;
  let open: { at: number; added: number; removed: string[] } | null = null;
  for (const { added, removed, count, value } of parts) {
    if (!added && !removed) {
      open = null;
      line += count;
      continue;
    }
    if (open === null) {
      open = { at: line, added: 0, removed: [] };
      changes.push(open);
    }
    if (removed) open.removed.push(...value.replace(/\n$/, '').split('\n'));
    else {
      open.added += count;
      line += count;
    }
  }
  return changes;
}
