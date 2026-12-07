import { describe, expect, it } from 'bun:test';
import type { ImportResolution, ParsedSnapshot, ParseFileInput } from '../index';
import { file, loadTestEngine } from './fixtures';

async function parse(files: ParseFileInput[]): Promise<ParsedSnapshot> {
  const engine = await loadTestEngine();
  return engine.parseSnapshot(files);
}

function resolutionOf(
  result: ParsedSnapshot,
  fromPath: string,
  specifier: string,
): ImportResolution | undefined {
  return result.importReferences.find(
    (ref) => ref.fromPath === fromPath && ref.specifier === specifier,
  )?.resolution;
}

function codesOf(result: ParsedSnapshot): string[] {
  return result.diagnostics.map((diag) => diag.code);
}

function tsconfig(input: {
  readonly extends?: string | readonly string[];
  readonly compilerOptions?: Record<string, unknown>;
}): string {
  return JSON.stringify(input);
}

function extendsChain(hops: number): ParseFileInput[] {
  const files: ParseFileInput[] = [];
  for (let index = 0; index <= hops; index += 1) {
    const body =
      index === hops
        ? { compilerOptions: { paths: { '@/*': ['./src/*'] } } }
        : { extends: `../c${index + 1}/tsconfig.json` };
    files.push(file(`c${index}/tsconfig.json`, JSON.stringify(body)));
  }
  files.push(file('c0/src/main.ts', "import '@/x';\n"), file(`c${hops}/src/x.ts`, ''));
  return files;
}

describe('alias resolution through the nearest config', () => {
  it('resolves an alias import through the nearest tsconfig.json', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
      file('src/app.ts', "import '@/components/button';\n"),
      file('src/components/button.tsx', ''),
    ]);

    expect(resolutionOf(result, 'src/app.ts', '@/components/button')).toEqual({
      kind: 'file',
      targetPath: 'src/components/button.tsx',
    });
  });

  it('falls back to jsconfig.json when no tsconfig.json applies', async () => {
    const result = await parse([
      file('jsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
      file('src/app.js', "import '@/util';\n"),
      file('src/util.js', ''),
    ]);

    expect(resolutionOf(result, 'src/app.js', '@/util')).toEqual({
      kind: 'file',
      targetPath: 'src/util.js',
    });
  });

  it('prefers a nested jsconfig.json over a root tsconfig.json', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./root/*'] } } })),
      file(
        'packages/a/jsconfig.json',
        tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
      ),
      file('packages/a/src/main.js', "import '@/x';\n"),
      file('packages/a/src/x.js', ''),
      file('root/x.js', ''),
      file('main.ts', "import '@/x';\n"),
      file('root/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'packages/a/src/main.js', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'packages/a/src/x.js',
    });
    expect(resolutionOf(result, 'main.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'root/x.ts',
    });
  });

  it('resolves two packages with different configs in one repo independently', async () => {
    const result = await parse([
      file(
        'packages/a/tsconfig.json',
        tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
      ),
      file(
        'packages/b/tsconfig.json',
        tsconfig({ compilerOptions: { paths: { '@/*': ['./lib/*'] } } }),
      ),
      file('packages/a/src/index.ts', "import '@/x';\n"),
      file('packages/a/src/x.ts', ''),
      file('packages/b/src/index.ts', "import '@/x';\n"),
      file('packages/b/lib/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'packages/a/src/index.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'packages/a/src/x.ts',
    });
    expect(resolutionOf(result, 'packages/b/src/index.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'packages/b/lib/x.ts',
    });
  });

  it('keeps relative imports resolving when a config has paths', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
      file('src/app.ts', "import './lib';\n"),
      file('src/lib.ts', ''),
    ]);

    expect(resolutionOf(result, 'src/app.ts', './lib')).toEqual({
      kind: 'file',
      targetPath: 'src/lib.ts',
    });
  });
});

describe('tsconfig extends', () => {
  it('inherits paths and a baseUrl declared in a relative string extends', async () => {
    const result = await parse([
      file(
        'configs/base.json',
        tsconfig({ compilerOptions: { baseUrl: '../app', paths: { '~/*': ['./src/*'] } } }),
      ),
      file('app/tsconfig.json', tsconfig({ extends: '../configs/base.json' })),
      file('app/src/main.ts', "import '~/thing';\n"),
      file('app/src/thing.ts', ''),
    ]);

    expect(resolutionOf(result, 'app/src/main.ts', '~/thing')).toEqual({
      kind: 'file',
      targetPath: 'app/src/thing.ts',
    });
  });

  it('applies the last entry of an array extends', async () => {
    const result = await parse([
      file('a.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./a/*'] } } })),
      file('b.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./b/*'] } } })),
      file('tsconfig.json', tsconfig({ extends: ['./a.json', './b.json'] })),
      file('main.ts', "import '@/x';\n"),
      file('a/x.ts', ''),
      file('b/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'b/x.ts',
    });
  });

  it('skips a package extends with tsconfig_extends_unsupported and keeps own paths', async () => {
    const result = await parse([
      file(
        'tsconfig.json',
        tsconfig({
          extends: '@tsconfig/node22/tsconfig.json',
          compilerOptions: { paths: { '@/*': ['./src/*'] } },
        }),
      ),
      file('main.ts', "import '@/x';\n"),
      file('src/x.ts', ''),
    ]);

    expect(result.diagnostics).toContainEqual({
      path: 'tsconfig.json',
      code: 'tsconfig_extends_unsupported',
      message: expect.any(String),
    });
    expect(resolutionOf(result, 'main.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'src/x.ts',
    });
  });

  it('reports an extends loop as tsconfig_extends_cycle without failing', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ extends: './base.json' })),
      file('base.json', tsconfig({ extends: './tsconfig.json' })),
      file('src/a.ts', "import './b';\n"),
      file('src/b.ts', ''),
    ]);

    expect(codesOf(result)).toContain('tsconfig_extends_cycle');
    expect(resolutionOf(result, 'src/a.ts', './b')).toEqual({
      kind: 'file',
      targetPath: 'src/b.ts',
    });
  });

  it('applies a 10-level extends chain', async () => {
    const result = await parse(extendsChain(10));

    expect(resolutionOf(result, 'c0/src/main.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'c10/src/x.ts',
    });
    expect(codesOf(result)).not.toContain('tsconfig_extends_too_deep');
  });

  it('stops an extends chain deeper than 10 levels with tsconfig_extends_too_deep', async () => {
    const result = await parse(extendsChain(11));

    expect(codesOf(result)).toContain('tsconfig_extends_too_deep');
    expect(result.truncated).toBe(true);
    expect(resolutionOf(result, 'c0/src/main.ts', '@/x')?.kind).not.toBe('file');
  });

  it('reports a relative extends that is missing from the snapshot', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ extends: './missing.json' })),
      file('main.ts', "import './x';\n"),
      file('x.ts', ''),
    ]);

    expect(codesOf(result)).toContain('tsconfig_extends_unresolved');
  });

  it('reports a malformed base config and still applies the child config', async () => {
    const result = await parse([
      file('base.json', '{"compilerOptions": {'),
      file(
        'tsconfig.json',
        tsconfig({
          extends: './base.json',
          compilerOptions: { paths: { '@/*': ['./src/*'] } },
        }),
      ),
      file('main.ts', "import '@/x';\n"),
      file('src/x.ts', ''),
    ]);

    expect(result.diagnostics).toContainEqual({
      path: 'base.json',
      code: 'config_malformed',
      message: expect.any(String),
    });
    expect(resolutionOf(result, 'main.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'src/x.ts',
    });
  });
});

describe('paths matching and targets', () => {
  it('uses the longest matching prefix', async () => {
    const result = await parse([
      file(
        'tsconfig.json',
        tsconfig({
          compilerOptions: {
            paths: { '@/*': ['./src/*'], '@/components/*': ['./ui/*'] },
          },
        }),
      ),
      file('main.ts', "import '@/components/button';\nimport '@/util';\n"),
      file('ui/button.ts', ''),
      file('src/components/button.ts', ''),
      file('src/util.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', '@/components/button')).toEqual({
      kind: 'file',
      targetPath: 'ui/button.ts',
    });
    expect(resolutionOf(result, 'main.ts', '@/util')).toEqual({
      kind: 'file',
      targetPath: 'src/util.ts',
    });
  });

  it('tries multiple targets in order and takes the first that resolves', async () => {
    const result = await parse([
      file(
        'tsconfig.json',
        tsconfig({ compilerOptions: { paths: { '@/*': ['./missing/*', './src/*'] } } }),
      ),
      file('main.ts', "import '@/x';\n"),
      file('src/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', '@/x')).toEqual({
      kind: 'file',
      targetPath: 'src/x.ts',
    });
  });

  it('maps a .js specifier to a TypeScript source through an alias', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
      file('main.ts', "import '@/feature.js';\n"),
      file('src/feature.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', '@/feature.js')).toEqual({
      kind: 'file',
      targetPath: 'src/feature.ts',
    });
  });

  it('resolves bare imports from a legacy baseUrl', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { baseUrl: './src' } })),
      file('main.ts', "import 'lib/util';\nimport 'react';\n"),
      file('src/lib/util.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', 'lib/util')).toEqual({
      kind: 'file',
      targetPath: 'src/lib/util.ts',
    });
    expect(resolutionOf(result, 'main.ts', 'react')).toEqual({
      kind: 'external',
      packageName: 'react',
    });
  });

  it('keeps a paths alias after the byte budget stops source parsing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(
      [
        file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
        file('src/a.ts', "import '@/x';\n"),
        file('src/x.ts', ''),
        file('z-big.ts', 'x'.repeat(200)),
      ],
      { parsedBytesBudget: 30 },
    );

    expect(result.truncated).toBe(true);
    expect(result.importReferences.map((ref) => ref.resolution)).toContainEqual({
      kind: 'file',
      targetPath: 'src/x.ts',
    });
  });

  it('keeps a paths alias with no target and a non-package specifier unresolved', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
      file('main.ts', "import '@/nope';\n"),
    ]);

    expect(resolutionOf(result, 'main.ts', '@/nope')).toEqual({ kind: 'unresolved' });
  });

  it('falls back to workspace and external resolution when a wildcard paths pattern has no target', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '*': ['./types/*'] } } })),
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/ui/package.json', JSON.stringify({ name: '@acme/ui' })),
      file('packages/ui/src/index.ts', ''),
      file('main.ts', "import 'react';\nimport '@acme/ui';\n"),
    ]);

    expect(resolutionOf(result, 'main.ts', 'react')).toEqual({
      kind: 'external',
      packageName: 'react',
    });
    expect(resolutionOf(result, 'main.ts', '@acme/ui')).toEqual({
      kind: 'workspace',
      packageRootPath: 'packages/ui',
      targetPath: 'packages/ui/src/index.ts',
    });
  });

  it('treats a __proto__ or constructor paths key like any other key', async () => {
    const result = await parse([
      file(
        'tsconfig.json',
        '{"compilerOptions":{"paths":{"__proto__/*":["./src/*"],"constructor/*":["./lib/*"]}}}',
      ),
      file('main.ts', "import '__proto__/x';\nimport 'constructor/y';\n"),
      file('src/x.ts', ''),
      file('lib/y.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', '__proto__/x')).toEqual({
      kind: 'file',
      targetPath: 'src/x.ts',
    });
    expect(resolutionOf(result, 'main.ts', 'constructor/y')).toEqual({
      kind: 'file',
      targetPath: 'lib/y.ts',
    });
  });
});

describe('paths caps and malformed configs', () => {
  it('caps paths keys at 1,000 and sets truncated with paths_capped', async () => {
    const paths: Record<string, string[]> = {};
    for (let index = 0; index <= 1000; index += 1) paths[`k${index}/*`] = ['./src/*'];
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths } })),
      file('main.ts', "import 'k0/x';\nimport 'k1000/x';\n"),
      file('src/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', 'k0/x')).toEqual({
      kind: 'file',
      targetPath: 'src/x.ts',
    });
    expect(resolutionOf(result, 'main.ts', 'k1000/x')?.kind).not.toBe('file');
    expect(result.truncated).toBe(true);
    expect(codesOf(result)).toContain('paths_capped');
  });

  it('caps paths targets at 20 per key and sets truncated with paths_capped', async () => {
    const targets = Array.from({ length: 20 }, (_, index) => `./missing${index}/*`);
    targets.push('./src/*');
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { 't/*': targets } } })),
      file('main.ts', "import 't/x';\n"),
      file('src/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'main.ts', 't/x')?.kind).not.toBe('file');
    expect(result.truncated).toBe(true);
    expect(codesOf(result)).toContain('paths_capped');
  });

  it('reports a malformed tsconfig.json as config_malformed without throwing', async () => {
    const result = await parse([
      file('tsconfig.json', '{"compilerOptions": {'),
      file('main.ts', "import '@/x';\nimport './y';\n"),
      file('y.ts', ''),
    ]);

    expect(result.diagnostics).toContainEqual({
      path: 'tsconfig.json',
      code: 'config_malformed',
      message: expect.any(String),
    });
    expect(resolutionOf(result, 'main.ts', '@/x')).toEqual({ kind: 'unresolved' });
    expect(resolutionOf(result, 'main.ts', './y')).toEqual({ kind: 'file', targetPath: 'y.ts' });
  });

  it('does not fall back past a malformed nearer config to an ancestor config', async () => {
    const result = await parse([
      file('tsconfig.json', tsconfig({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
      file('packages/a/tsconfig.json', '{"compilerOptions": {'),
      file('packages/a/src/main.ts', "import '@/x';\n"),
      file('src/x.ts', ''),
    ]);

    expect(resolutionOf(result, 'packages/a/src/main.ts', '@/x')?.kind).not.toBe('file');
  });
});
