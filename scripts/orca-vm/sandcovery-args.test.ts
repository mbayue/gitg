import { describe, expect, it } from 'bun:test';
import { countTestsRun, readVerifyArgs } from './sandcovery-args';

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
