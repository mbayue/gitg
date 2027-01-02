import { describe, expect, it } from 'bun:test';
import {
  countTestsRun,
  failedTests,
  projectSummary,
  readOldRun,
  readShotArgs,
  readVerifyArgs,
} from './sandcovery-args';

const COMMITTED = new Set(['e2e/bloom.e2e.ts', 'server/app.test.ts', 'server/app.ts']);
const read = (...args: string[]) => readVerifyArgs(args, (path) => COMMITTED.has(path));

describe('readVerifyArgs', () => {
  it('runs everything, the checks, or one file', () => {
    expect(read().run).toBe('all');
    expect(read('--check').run).toBe('check');
    expect(read('--spec', 'e2e/bloom.e2e.ts')).toMatchObject({
      run: 'e2e-file',
      spec: 'e2e/bloom.e2e.ts',
    });
    expect(read('--spec', 'server/app.test.ts').run).toBe('bun-file');
    expect(read('--slug', 'ec2/4x8').slug).toBe('ec2/4x8');
    expect(read('--spec', 'server/app.test.ts').old).toBeUndefined();
    expect(read('--spec', 'server/app.test.ts', '--old', 'HEAD~1').old).toBe('HEAD~1');
  });

  it('reads --spec=file and Windows paths', () => {
    expect(read('--spec=e2e/bloom.e2e.ts').spec).toBe('e2e/bloom.e2e.ts');
    expect(read('--spec', 'e2e\\bloom.e2e.ts').spec).toBe('e2e/bloom.e2e.ts');
  });

  it('stops instead of running something else', () => {
    for (const args of [
      ['--spec'],
      ['--spec='],
      ['--spec', 'e2e/missing.e2e.ts'],
      ['--spec', 'e2e/../e2e/bloom.e2e.ts'],
      ['--spec', 'server/app.ts'],
      ['--spec', 'e2e/bloom.e2e.ts', '--spec', 'server/app.test.ts'],
      ['--check', '--spec', 'e2e/bloom.e2e.ts'],
      ['--specs', 'e2e/bloom.e2e.ts'],
      ['--old', 'HEAD~1'],
      ['--check', '--old', 'HEAD~1'],
      ['--spec', 'e2e/bloom.e2e.ts', '--old', ''],
      ['e2e/bloom.e2e.ts'],
    ]) {
      expect(() => read(...args)).toThrow();
    }
  });
});

describe('countTestsRun', () => {
  it('counts what ran, and not what was skipped', () => {
    expect(countTestsRun('  1 skipped\n  7 passed (21.6s)\n')).toBe(7);
    expect(countTestsRun('  1 failed\n    [desktop] › a.e2e.ts\n  2 passed (3s)\n')).toBe(3);
    expect(countTestsRun(' 12 pass\n 0 fail\nRan 12 tests across 1 file.\n')).toBe(12);
    expect(countTestsRun('Running 4 tests using 1 worker\n  4 skipped\n')).toBe(0);
    expect(countTestsRun('')).toBe(0);
  });
});

describe('projectSummary', () => {
  it('distinguishes skipped projects from failed runs and counts executed tests', () => {
    expect(projectSummary('', '0')).toBe('skipped (0 tests run)');
    expect(projectSummary('  3 skipped\n', '0')).toBe('skipped (0 tests run)');
    expect(projectSummary('  1 passed (1s)\n', '0')).toBe('1 test run');
    expect(projectSummary('  2 passed\n  1 skipped\n', '0')).toBe('2 tests run');
    expect(projectSummary('  1 failed\n  2 passed\n', '1')).toBe('3 tests reported (run failed)');
    expect(projectSummary('', 'unknown')).toBe('0 tests reported (run failed)');
    expect(projectSummary('  1 failed\n', '1')).toBe('1 test reported (run failed)');
  });
});

describe('readOldRun', () => {
  it('wants a test that ran and failed', () => {
    expect(readOldRun(' 2 pass\n 1 fail\n', ['1'])).toBe('failed as expected');
    // One project can leave the file out.
    expect(readOldRun('  1 failed\n  18 passed (57s)\n', ['1', '0'])).toBe('failed as expected');
    expect(readOldRun(' 3 pass\n 0 fail\n', ['0'])).toBe('passed');
  });

  it('does not take a run that broke for a test that failed', () => {
    expect(readOldRun(' 0 pass\n 1 fail\n 1 error\n', ['1'])).toBe('did not run');
    expect(readOldRun('', ['1'])).toBe('did not run');
    expect(readOldRun('  1 failed\n', ['error: timed out'])).toBe('did not run');
    expect(readOldRun('  1 failed\n', ['1', 'unknown'])).toBe('did not run');
    expect(readOldRun('  1 failed\n', [])).toBe('did not run');
  });
});

describe('readShotArgs', () => {
  it('reads named and unnamed routes with optional selector, slug, output dir, and full-page', () => {
    expect(
      readShotArgs([
        '--route',
        'home=/',
        '--route',
        'edited=/mock/gitg/commit/abc/graph?compare=def&node=src/App.tsx',
        '--wait',
        '.cm-line.code-new',
        '--slug',
        'ec2/2x4',
        '--out',
        '/tmp/shots',
        '--full-page',
      ]),
    ).toEqual({
      routes: [
        { name: 'home', path: '/' },
        { name: 'edited', path: '/mock/gitg/commit/abc/graph?compare=def&node=src/App.tsx' },
      ],
      waitFor: '.cm-line.code-new',
      slug: 'ec2/2x4',
      out: '/tmp/shots',
      fullPage: true,
    });
    expect(readShotArgs(['--route', '/mock/gitg/graph'])).toEqual({
      routes: [{ name: 'route-1', path: '/mock/gitg/graph' }],
      waitFor: undefined,
      slug: undefined,
      out: undefined,
      fullPage: false,
    });
  });

  it('rejects missing, invalid, duplicate, or external routes', () => {
    for (const args of [
      [],
      ['--route', ''],
      ['--route', 'https://example.com/'],
      ['--route', '//evil.example/'],
      ['--route', '../escape=/'],
      ['--route', 'home=/', '--route', 'Home=/graph'],
      ['--route', '/a', '--wait', ''],
      ['--route', '/a', '--out', ''],
      ['--route', '/a', 'extra-positional'],
      Array.from({ length: 13 }, (_, index) => ['--route', `r${index + 1}=/p${index + 1}`]).flat(),
    ]) {
      expect(() => readShotArgs(args)).toThrow();
    }
  });
});

describe('failedTests', () => {
  it('names the failed tests of a Playwright run with their project', () => {
    const output = [
      '  1) [desktop] › e2e/a.e2e.ts:1:1 › opens a menu ───────',
      '  1 failed',
      '    [desktop] › e2e/a.e2e.ts:1:1 › opens a menu ───────',
      '  1 skipped',
      '  175 passed (4.2m)',
      '  1 failed',
      '    [mobile] › e2e/a.e2e.ts:1:1 › opens a menu ',
      '  174 passed (4.1m)',
    ].join('\r\n');
    expect(failedTests(output)).toEqual([
      '[desktop] › e2e/a.e2e.ts:1:1 › opens a menu',
      '[mobile] › e2e/a.e2e.ts:1:1 › opens a menu',
    ]);
  });

  it('names each failed test of `bun test` once, without colours and timings', () => {
    const line = '\u001b[31m(fail)\u001b[0m math > adds [16.46ms]';
    const output = `${line}\n(pass) math > subtracts [1.00ms]\n1 tests failed:\n${line}\n`;
    expect(failedTests(output)).toEqual(['math > adds']);
  });

  it('lists the `bun test` failures first, so the cap does not hide them', () => {
    const output = '(fail) math > adds\n  1 failed\n    [desktop] › e2e/a.e2e.ts:1:1 › opens\n';
    const reversed = '  1 failed\n    [desktop] › e2e/a.e2e.ts:1:1 › opens\n(fail) math > adds\n';
    for (const mixed of [output, reversed]) {
      expect(failedTests(mixed, 1)).toEqual(['math > adds', '1 more not listed']);
    }
  });

  it('caps the list and says how many more there are', () => {
    const output = ['a', 'b', 'c'].map((name) => `(fail) ${name}`).join('\n');
    expect(failedTests(output, 2)).toEqual(['a', 'b', '1 more not listed']);
    expect(failedTests(output, 3)).toEqual(['a', 'b', 'c']);
    expect(failedTests(' 3 pass\n 0 fail\n')).toEqual([]);
  });
});
