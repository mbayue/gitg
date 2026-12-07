export function countLines(content: string): number {
  if (content.length === 0) return 0;
  let newlines = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) === 10) newlines += 1;
  }
  return content.endsWith('\n') ? newlines : newlines + 1;
}

/** Weights and caps from v3 so complexity overlays stay comparable. */
export function complexityScore(loc: number, importCount: number, exportCount: number): number {
  return (
    Math.min(loc / 2000, 1) * 0.5 +
    Math.min(importCount / 50, 1) * 0.3 +
    Math.min(exportCount / 50, 1) * 0.2
  );
}
