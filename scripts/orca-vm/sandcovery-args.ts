import { parseArgs } from 'node:util';

export interface VerifyArgs {
  /** `check`: repository checks only; `all`: those and every e2e project; else one test file. */
  readonly run: 'all' | 'check' | 'e2e-file' | 'bun-file';
  readonly spec: string | undefined;
  /** An older commit to run `spec` against, to see that it fails there. */
  readonly old: string | undefined;
  /** The machine to run on, such as `ec2/4x8`. */
  readonly slug: string | undefined;
}

const SPEC_HELP =
  '--spec needs one committed test file, such as e2e/bloom.e2e.ts or server/app.test.ts.';

/**
 * Reads the command line. `isCommitted` says whether a path is a file of the commit
 * under exactly that name: another spelling of it would match no test.
 */
export function readVerifyArgs(
  args: readonly string[],
  isCommitted: (path: string) => boolean,
): VerifyArgs {
  const { values } = parseArgs({
    args: [...args],
    options: {
      check: { type: 'boolean' },
      spec: { type: 'string', multiple: true },
      old: { type: 'string' },
      slug: { type: 'string' },
    },
  });
  const slug = values.slug?.trim() || undefined;
  const old = values.old?.trim();
  if (old === '') throw new Error('--old needs a commit, such as HEAD~1.');
  if (values.spec === undefined) {
    if (old !== undefined) throw new Error('--old needs --spec.');
    return { run: values.check ? 'check' : 'all', spec: undefined, old, slug };
  }

  if (values.check) throw new Error('Use either --check or --spec, not both.');
  const [given, ...others] = values.spec;
  const spec = given?.replaceAll('\\', '/') ?? '';
  const isE2e = /^e2e\/.+\.e2e\.ts$/.test(spec);
  if (others.length > 0 || !(isE2e || /\.test\.tsx?$/.test(spec)) || !isCommitted(spec)) {
    throw new Error(SPEC_HELP);
  }
  return { run: isE2e ? 'e2e-file' : 'bun-file', spec, old, slug };
}

/** How many tests ran, from the closing lines of Playwright or `bun test`; skipped ones did not. */
export function countTestsRun(output: string): number {
  const counts = output.matchAll(/^\s*(\d+) (?:pass|passed|fail|failed|flaky)\b/gm);
  return [...counts].reduce((sum, [, count]) => sum + Number(count), 0);
}

/** A project excluded by the spec filter exits successfully without running tests. */
export function projectSummary(output: string, exit: string): string {
  const count = countTestsRun(output);
  const tests = `${count} ${count === 1 ? 'test' : 'tests'}`;
  if (exit !== '0') return `${tests} reported (run failed)`;
  if (count === 0) return 'skipped (0 tests run)';
  return `${tests} run`;
}

export interface ShotTarget {
  readonly name: string;
  readonly path: string;
}

export interface ShotArgs {
  /** One or more app paths to capture (`name=/path` or `/path`). */
  readonly routes: readonly ShotTarget[];
  /** Optional CSS selector to wait for before taking each screenshot. */
  readonly waitFor: string | undefined;
  /** Optional output directory for downloaded PNGs. */
  readonly out: string | undefined;
  /** The machine to run on, such as `ec2/2x4`. */
  readonly slug: string | undefined;
  /** Whether to capture the full scrollable page instead of the viewport. */
  readonly fullPage: boolean;
}

const MAX_SHOT_ROUTES = 12;
const SHOT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SHOT_HELP =
  '--route needs one or more app paths (starting with /), such as --route home=/ or --route edited=/mock/gitg/...';

function parseShotTarget(raw: string, index: number): ShotTarget {
  const value = raw.trim();
  const equals = value.indexOf('=');
  const hasName = equals > 0 && !value.startsWith('/');
  const name = hasName ? value.slice(0, equals).trim() : `route-${index + 1}`;
  const path = (hasName ? value.slice(equals + 1) : value).trim();
  if (!SHOT_NAME_RE.test(name) || !path.startsWith('/') || path.startsWith('//')) {
    throw new Error(SHOT_HELP);
  }
  return { name, path };
}

/** Reads command-line arguments for `sandcovery-shots.ts`. */
export function readShotArgs(args: readonly string[]): ShotArgs {
  const { values } = parseArgs({
    args: [...args],
    options: {
      route: { type: 'string', multiple: true },
      wait: { type: 'string' },
      out: { type: 'string' },
      slug: { type: 'string' },
      'full-page': { type: 'boolean' },
    },
  });
  const rawRoutes = values.route ?? [];
  if (rawRoutes.length === 0 || rawRoutes.length > MAX_SHOT_ROUTES) {
    throw new Error(SHOT_HELP);
  }
  const seen = new Set<string>();
  const routes = rawRoutes.map((raw, index) => {
    const target = parseShotTarget(raw, index);
    const key = target.name.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate screenshot route name: ${target.name}`);
    seen.add(key);
    return target;
  });
  const waitFor = values.wait?.trim();
  if (waitFor === '') throw new Error('--wait needs a non-empty CSS selector.');
  const out = values.out?.trim();
  if (out === '') throw new Error('--out needs a non-empty directory path.');
  const slug = values.slug?.trim() || undefined;
  return { routes, waitFor, out, slug, fullPage: Boolean(values['full-page']) };
}

/**
 * Whether tests failed on the old code, as they should. A file that does not load
 * there, such as for a missing export, fails too, but says nothing about the tests.
 */
export function readOldRun(
  output: string,
  exits: readonly string[],
): 'failed as expected' | 'passed' | 'did not run' {
  const isFinished = exits.length > 0 && exits.every((code) => code === '0' || code === '1');
  const isLoaded = !/^\s*\d+ errors?\b/m.test(output);
  if (!isFinished || !isLoaded || countTestsRun(output) === 0) return 'did not run';
  return /^\s*[1-9]\d* (?:fail|failed)\b/m.test(output) ? 'failed as expected' : 'passed';
}

/**
 * The titles of the failed tests, from the `(fail)` lines of `bun test` and
 * Playwright's closing list, each once. Beyond `limit`, a last line says how many more there are.
 */
export function failedTests(output: string, limit = 20): string[] {
  const text = Bun.stripANSI(output).replaceAll('\r', '');
  const titles = new Set<string>();
  for (const [, title = ''] of text.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gm)) {
    titles.add(title);
  }
  for (const [, list = ''] of text.matchAll(/^ +\d+ failed\n((?: {4}\[.*(?:\n|$))+)/gm)) {
    for (const line of list.trimEnd().split('\n')) titles.add(line.replace(/[\s─]+$/, '').trim());
  }
  const more = titles.size - limit;
  const shown = [...titles].slice(0, limit);
  return more > 0 ? [...shown, `${more} more not listed`] : shown;
}
