import { parseArgs } from 'node:util';

export interface VerifyArgs {
  /** `check`: repository checks only; `all`: those and every e2e project; else one test file. */
  readonly run: 'all' | 'check' | 'e2e-file' | 'bun-file';
  readonly spec: string | undefined;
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
      slug: { type: 'string' },
    },
  });
  const slug = values.slug?.trim() || undefined;
  if (values.spec === undefined)
    return { run: values.check ? 'check' : 'all', spec: undefined, slug };

  if (values.check) throw new Error('Use either --check or --spec, not both.');
  const [given, ...others] = values.spec;
  const spec = given?.replaceAll('\\', '/') ?? '';
  const isE2e = /^e2e\/.+\.e2e\.ts$/.test(spec);
  if (others.length > 0 || !(isE2e || /\.test\.tsx?$/.test(spec)) || !isCommitted(spec)) {
    throw new Error(SPEC_HELP);
  }
  return { run: isE2e ? 'e2e-file' : 'bun-file', spec, slug };
}

/** How many tests ran, from the closing lines of Playwright or `bun test`; skipped ones did not. */
export function countTestsRun(output: string): number {
  const counts = output.matchAll(/^\s*(\d+) (?:pass|passed|fail|failed|flaky)\b/gm);
  return [...counts].reduce((sum, [, count]) => sum + Number(count), 0);
}
