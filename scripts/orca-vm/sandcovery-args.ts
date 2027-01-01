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
