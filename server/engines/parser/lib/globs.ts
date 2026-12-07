import type { ParseRun } from './run';

export interface WorkspaceGlobSet {
  readonly include: readonly Bun.Glob[];
  readonly exclude: readonly Bun.Glob[];
}

/**
 * Compiles npm and Cargo workspace patterns the same way: a leading `!` is an
 * exclusion, a leading `./` and a trailing `/` are normalized away, and a glob
 * the runtime rejects is malformed manifest content, not a crash.
 */
export function compileWorkspaceGlobs(
  patterns: readonly string[],
  manifestPath: string,
  run: ParseRun,
): WorkspaceGlobSet {
  const include: Bun.Glob[] = [];
  const exclude: Bun.Glob[] = [];

  for (const raw of patterns) {
    // Trim first: a leading-space ` !pattern` is still an exclusion, and Bun's
    // own `!` handling would otherwise match everything else as an include.
    const trimmed = raw.trim();
    const negated = trimmed.startsWith('!');
    const pattern = normalizeWorkspaceGlob(negated ? trimmed.slice(1) : trimmed);
    if (pattern === '') continue;

    try {
      const glob = new Bun.Glob(pattern);
      (negated ? exclude : include).push(glob);
    } catch {
      run.diagnose(manifestPath, 'manifest_malformed');
    }
  }

  return { include, exclude };
}

export function normalizeWorkspaceGlob(pattern: string): string {
  let normalized = pattern.replace(/\\/g, '/').trim();
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}
