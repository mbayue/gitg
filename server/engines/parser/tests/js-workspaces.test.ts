import { describe, expect, it } from 'bun:test';
import type { ImportReference, Package, ParsedSnapshot } from '../index';
import { file, loadTestEngine } from './fixtures';

function packageRows(result: ParsedSnapshot): unknown[] {
  return result.packages.map((pkg: Package) => [
    pkg.ecosystem,
    pkg.manager,
    pkg.name ?? null,
    pkg.rootPath,
    pkg.manifestPath,
  ]);
}

function resolutionsOf(refs: readonly ImportReference[]): unknown[] {
  return refs.map((ref) => ref.resolution);
}

function memberManifest(name: string): string {
  return JSON.stringify({ name, version: '1.0.0' });
}

describe('workspace Package detection', () => {
  it('reports the root and every declared npm workspace member as Packages', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/ui/package.json', memberManifest('@acme/ui')),
      file('packages/core/package.json', memberManifest('@acme/core')),
      file('packages/core/src/index.ts', ''),
    ]);

    expect(packageRows(result)).toEqual([
      ['npm', 'npm', 'root', '', 'package.json'],
      ['npm', 'npm', '@acme/core', 'packages/core', 'packages/core/package.json'],
      ['npm', 'npm', '@acme/ui', 'packages/ui', 'packages/ui/package.json'],
    ]);
  });

  it('accepts the { packages } object form of workspaces', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: { packages: ['apps/*'] } })),
      file('apps/web/package.json', memberManifest('web')),
    ]);

    expect(packageRows(result)).toContainEqual([
      'npm',
      'npm',
      'web',
      'apps/web',
      'apps/web/package.json',
    ]);
  });

  it('infers the bun manager from packageManager for a bun workspace', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        JSON.stringify({ name: 'root', packageManager: 'bun@1.4.5', workspaces: ['pkgs/*'] }),
      ),
      file('pkgs/a/package.json', memberManifest('a')),
    ]);

    expect(result.packages.map((pkg) => pkg.manager)).toEqual(['bun', 'bun']);
  });

  it('infers the yarn manager from packageManager for a yarn workspace', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        JSON.stringify({ name: 'root', packageManager: 'yarn@4.5.0', workspaces: ['libs/*'] }),
      ),
      file('libs/a/package.json', memberManifest('a')),
    ]);

    expect(result.packages.map((pkg) => pkg.manager)).toEqual(['yarn', 'yarn']);
  });

  it('detects a pnpm workspace from pnpm-workspace.yaml and excludes negated patterns', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root' })),
      file('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n  - "!packages/legacy"\n'),
      file('packages/ui/package.json', memberManifest('@acme/ui')),
      file('packages/legacy/package.json', memberManifest('@acme/legacy')),
    ]);

    expect(packageRows(result)).toEqual([
      ['npm', 'pnpm', 'root', '', 'package.json'],
      ['npm', 'pnpm', '@acme/ui', 'packages/ui', 'packages/ui/package.json'],
    ]);
  });

  it('applies ! exclusions from package.json workspaces', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        JSON.stringify({ name: 'root', workspaces: ['packages/*', '!packages/old'] }),
      ),
      file('packages/ui/package.json', memberManifest('ui')),
      file('packages/old/package.json', memberManifest('old')),
    ]);

    expect(packageRows(result).map((row) => (row as unknown[])[2])).toEqual(['root', 'ui']);
  });

  it('treats a pattern with leading whitespace before ! as an exclusion', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        JSON.stringify({ name: 'root', workspaces: ['packages/*', ' !packages/old'] }),
      ),
      file('packages/ui/package.json', memberManifest('ui')),
      file('packages/old/package.json', memberManifest('old')),
      file('loose/x/package.json', memberManifest('loose-x')),
    ]);

    expect(packageRows(result).map((row) => (row as unknown[])[2])).toEqual(['root', 'ui']);
  });

  it('reports only the declared members when a pnpm workspace has no root package.json', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pnpm-workspace.yaml', 'packages:\n  - libs/*\n'),
      file('libs/a/package.json', memberManifest('a')),
    ]);

    expect(packageRows(result)).toEqual([['npm', 'pnpm', 'a', 'libs/a', 'libs/a/package.json']]);
  });

  it('ignores workspace declarations from an undeclared nested package.json', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file(
        'tools/fixtures/package.json',
        JSON.stringify({ name: 'fixture', workspaces: ['fixtures/*'] }),
      ),
      file('tools/fixtures/fixtures/f/package.json', memberManifest('fixture-f')),
      file('packages/a/package.json', memberManifest('a')),
    ]);

    expect(packageRows(result).map((row) => (row as unknown[])[2])).toEqual(['root', 'a']);
  });

  it('applies workspace declarations from a declared nested package.json', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/a/package.json', JSON.stringify({ name: 'a', workspaces: ['fixtures/*'] })),
      file('packages/a/fixtures/f/package.json', memberManifest('fixture-f')),
      file('packages/a/fixtures/f/index.ts', ''),
    ]);

    expect(packageRows(result).map((row) => (row as unknown[])[3])).toEqual([
      '',
      'packages/a',
      'packages/a/fixtures/f',
    ]);
  });

  it('ignores an undeclared nested pnpm-workspace.yaml', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('tools/fixtures/pnpm-workspace.yaml', 'packages:\n  - fixtures/*\n'),
      file('tools/fixtures/fixtures/x/package.json', memberManifest('x')),
      file('packages/a/package.json', memberManifest('a')),
    ]);

    expect(packageRows(result).map((row) => (row as unknown[])[3])).toEqual(['', 'packages/a']);
  });

  it('does not infer pnpm from an undeclared nested pnpm-workspace.yaml', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('tools/fixtures/pnpm-workspace.yaml', 'packages:\n  - fixtures/*\n'),
      file('tools/fixtures/fixtures/x/package.json', memberManifest('x')),
      file('packages/a/package.json', memberManifest('a')),
    ]);

    expect(result.packages.map((pkg) => pkg.manager)).toEqual(['npm', 'npm']);
  });

  it('infers pnpm from a pnpm-workspace.yaml in an active member directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/a/package.json', memberManifest('a')),
      file('packages/a/pnpm-workspace.yaml', 'packages:\n  - libs/*\n'),
      file('packages/a/libs/b/package.json', memberManifest('b')),
    ]);

    expect(result.packages.map((pkg) => pkg.manager)).toEqual(['pnpm', 'pnpm', 'pnpm']);
  });

  it('resolves a deep declared chain once even with thousands of undeclared manifests', async () => {
    const engine = await loadTestEngine();
    const depth = 300;
    const files = [
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['chain/c0'] })),
    ];
    let directory = 'chain';
    for (let index = 0; index < depth; index += 1) {
      directory = `${directory}/c${index}`;
      files.push(
        file(
          `${directory}/package.json`,
          JSON.stringify({
            name: `c${index}`,
            ...(index + 1 < depth ? { workspaces: [`c${index + 1}`] } : {}),
          }),
        ),
      );
    }
    for (let index = 0; index < 3_000; index += 1) {
      files.push(file(`loose/u${index}/package.json`, JSON.stringify({ name: `u${index}` })));
    }
    files.push(file('dir200/x/package.json', JSON.stringify({ name: 'x' })));

    const start = performance.now();
    const result = await engine.parseSnapshot(files);
    const elapsed = performance.now() - start;

    expect(result.packages.filter((pkg) => pkg.rootPath.startsWith('chain/'))).toHaveLength(depth);
    expect(result.packages.some((pkg) => pkg.rootPath.startsWith('loose/'))).toBe(false);
    expect(result.packages.some((pkg) => pkg.rootPath === 'dir200/x')).toBe(false);
    // Regression guard for the quadratic workspace walk: about 2 s alone and up
    // to 5.1 s under full-suite load, so 20 s leaves ~4x headroom. The bug it
    // guards ran for minutes (300 declarations over 3,000 manifests), far
    // above this limit.
    expect(elapsed).toBeLessThan(20_000);
  }, 30_000);

  it('declares 10,000 members that all use ** once, not once per member', async () => {
    const engine = await loadTestEngine();
    const files = [file('package.json', JSON.stringify({ name: 'root', workspaces: ['**'] }))];
    for (let index = 0; index < 10_000; index += 1) {
      files.push(
        file(`m${index}/package.json`, JSON.stringify({ name: `m${index}`, workspaces: ['**'] })),
      );
    }

    const start = performance.now();
    const result = await engine.parseSnapshot(files);
    const elapsed = performance.now() - start;

    expect(result.packages).toHaveLength(10_001);
    expect(elapsed).toBeLessThan(3_000);
  });

  it('stops the workspace membership walk when the deadline passes inside it', async () => {
    const engine = await loadTestEngine();
    const realNow = Date.now;
    let armed = false;
    Date.now = (): number => {
      if (armed) return realNow() + 60_000;
      const stack = new Error().stack ?? '';
      if (stack.includes('activeWorkspaceMemberDirectories')) {
        armed = true;
        return realNow() + 60_000;
      }
      return realNow();
    };

    const files = [file('package.json', JSON.stringify({ name: 'root', workspaces: ['**'] }))];
    for (let index = 0; index < 100; index += 1) {
      files.push(file(`m${index}/package.json`, JSON.stringify({ name: `m${index}` })));
    }

    let result: ParsedSnapshot;
    try {
      result = await engine.parseSnapshot(files, { deadline: realNow() + 30_000 });
    } finally {
      Date.now = realNow;
    }

    expect(result.truncated).toBe(true);
    expect(result.packages).toEqual([
      {
        ecosystem: 'npm',
        manager: 'npm',
        name: 'root',
        rootPath: '',
        manifestPath: 'package.json',
      },
    ]);
  });

  it('caps workspace globs at 200 patterns and sets truncated with a diagnostic', async () => {
    const engine = await loadTestEngine();
    const patterns = Array.from({ length: 201 }, (_, index) => `dir${index}/*`);
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: patterns })),
    ]);

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('workspace_globs_capped');
  });

  it('skips a workspace glob longer than 256 characters with a diagnostic', async () => {
    const engine = await loadTestEngine();
    const longPattern = `packages/${'a'.repeat(300)}/*`;
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: [longPattern] })),
      file('packages/x/package.json', memberManifest('x')),
    ]);

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('workspace_globs_capped');
    expect(packageRows(result)).toEqual([['npm', 'npm', 'root', '', 'package.json']]);
  });

  it('reports a malformed pnpm-workspace.yaml as manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pnpm-workspace.yaml', 'packages: [unclosed\n  - : :'),
    ]);

    expect(result.packages).toEqual([]);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });

  it('reports a cyclic YAML alias in pnpm-workspace.yaml as manifest_malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pnpm-workspace.yaml', 'packages: &p\n  - *p\n'),
    ]);

    expect(result.packages).toEqual([]);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });

  it('reports a deeply nested pnpm-workspace.yaml as manifest_malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pnpm-workspace.yaml', `packages: ${'['.repeat(100_000)}`),
    ]);

    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });

  it('reports workspaces with the wrong shape as manifest_malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: 42 })),
      file('packages/ui/package.json', memberManifest('ui')),
    ]);

    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
    expect(packageRows(result)).toEqual([]);
  });
});

describe('workspace bare-import resolution', () => {
  const workspaceFiles = [
    file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*', 'apps/*'] })),
    file(
      'packages/ui/package.json',
      JSON.stringify({
        name: '@acme/ui',
        exports: {
          '.': { types: './src/index.ts', import: './dist/index.js', default: './dist/index.cjs' },
          './button': './src/button.tsx',
          './theme/*': './src/theme/*.ts',
          './private': null,
        },
      }),
    ),
    file('packages/ui/src/index.ts', ''),
    file('packages/ui/src/button.tsx', ''),
    file('packages/ui/src/theme/dark.ts', ''),
    file('apps/web/package.json', memberManifest('web')),
  ];

  it('falls back past an exports target that is not in the snapshot', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file(
        'libs/ui/package.json',
        JSON.stringify({
          name: 'ui',
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          main: './lib/main.js',
        }),
      ),
      file('libs/ui/lib/main.ts', ''),
      file(
        'libs/only-src/package.json',
        JSON.stringify({ name: 'only-src', exports: { '.': './dist/index.js' } }),
      ),
      file('libs/only-src/src/index.ts', ''),
      file('apps/x.ts', "import 'ui';\nimport 'only-src';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'libs/ui', targetPath: 'libs/ui/lib/main.ts' },
      {
        kind: 'workspace',
        packageRootPath: 'libs/only-src',
        targetPath: 'libs/only-src/src/index.ts',
      },
    ]);
  });

  it('caps exports target arrays at 20 entries per key', async () => {
    const engine = await loadTestEngine();
    const targets = Array.from({ length: 20 }, (_, index) => `./missing-${index}.js`);
    targets.push('./special/entry.js');

    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file('libs/ui/package.json', JSON.stringify({ name: 'ui', exports: { '.': targets } })),
      file('libs/ui/special/entry.ts', ''),
      file('apps/x.ts', "import 'ui';\nimport 'ui';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'libs/ui' },
      { kind: 'workspace', packageRootPath: 'libs/ui' },
    ]);
  });

  it('resolves a bare workspace import to the exports entry, honouring condition object order', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      ...workspaceFiles,
      file('apps/web/src/a.ts', "import '@acme/ui';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'packages/ui', targetPath: 'packages/ui/src/index.ts' },
    ]);
  });

  it('resolves a subpath through exact and pattern exports keys', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      ...workspaceFiles,
      file('apps/web/src/a.ts', "import '@acme/ui/button';\nimport '@acme/ui/theme/dark';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      {
        kind: 'workspace',
        packageRootPath: 'packages/ui',
        targetPath: 'packages/ui/src/button.tsx',
      },
      {
        kind: 'workspace',
        packageRootPath: 'packages/ui',
        targetPath: 'packages/ui/src/theme/dark.ts',
      },
    ]);
  });

  it('breaks equal-prefix pattern ties with the longer exports key, like Node', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file(
        'libs/pkg/package.json',
        JSON.stringify({ name: 'pkg', exports: { './*': './src/*', './*.js': './lib/*.ts' } }),
      ),
      file('libs/pkg/src/foo.js', ''),
      file('libs/pkg/lib/foo.ts', ''),
      file('apps/x.ts', "import 'pkg/foo.js';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'libs/pkg', targetPath: 'libs/pkg/lib/foo.ts' },
    ]);
  });

  it('resolves to the package root without a target when exports blocks the subpath', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      ...workspaceFiles,
      file('apps/web/src/a.ts', "import '@acme/ui/private';\nimport '@acme/ui/missing';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'packages/ui' },
      { kind: 'workspace', packageRootPath: 'packages/ui' },
    ]);
  });

  it('stays at the package root when exports exists but does not list the subpath', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file('libs/ui/package.json', JSON.stringify({ name: 'ui', exports: { '.': './index.js' } })),
      file('libs/ui/index.js', ''),
      file('libs/ui/private.ts', ''),
      file('apps/x.ts', "import 'ui/private';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'libs/ui' },
    ]);
  });

  it('reports an overlong workspace name without adding it to the bare-import lookup', async () => {
    const engine = await loadTestEngine();
    const long = 'p'.repeat(2_000);
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file('libs/pkg/package.json', JSON.stringify({ name: long })),
      file('libs/pkg/index.ts', ''),
      // The 1,024-character truncation must not masquerade as a real workspace name.
      file('apps/x.ts', `import '${long.slice(0, 1_024)}';\n`),
    ]);

    expect(result.packages.some((pkg) => pkg.rootPath === 'libs/pkg')).toBe(true);
    expect(result.diagnostics.some((diag) => diag.code === 'name_too_long')).toBe(true);
    const reference = result.importReferences.find((ref) => ref.fromPath === 'apps/x.ts');
    expect(reference?.resolution.kind).not.toBe('workspace');
  });

  it('falls back to module, main, and types when there is no exports field', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file('libs/lg/package.json', JSON.stringify({ name: 'lg', main: './lib/main.js' })),
      file('libs/lg/lib/main.ts', ''),
      file(
        'libs/mod/package.json',
        JSON.stringify({ name: 'mod', module: './esm.ts', main: './cjs.js' }),
      ),
      file('libs/mod/esm.ts', ''),
      file('apps/x.ts', "import 'lg';\nimport 'mod';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'libs/lg', targetPath: 'libs/lg/lib/main.ts' },
      { kind: 'workspace', packageRootPath: 'libs/mod', targetPath: 'libs/mod/esm.ts' },
    ]);
  });

  it('falls back to src/index.* and then index.* when no entry field is set', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file('libs/src-only/package.json', JSON.stringify({ name: 'src-only' })),
      file('libs/src-only/src/index.ts', ''),
      file('libs/root-only/package.json', JSON.stringify({ name: 'root-only' })),
      file('libs/root-only/index.js', ''),
      file('apps/x.ts', "import 'src-only';\nimport 'root-only';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      {
        kind: 'workspace',
        packageRootPath: 'libs/src-only',
        targetPath: 'libs/src-only/src/index.ts',
      },
      {
        kind: 'workspace',
        packageRootPath: 'libs/root-only',
        targetPath: 'libs/root-only/index.js',
      },
    ]);
  });

  it('resolves a subpath without exports relative to the package root', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['libs/*'] })),
      file('libs/lg/package.json', JSON.stringify({ name: 'lg' })),
      file('libs/lg/deep/file.ts', ''),
      file('apps/x.ts', "import 'lg/deep/file';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'libs/lg', targetPath: 'libs/lg/deep/file.ts' },
    ]);
  });

  it('keeps a bare import of an undeclared nested package external', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('tools/fixture/package.json', JSON.stringify({ name: '@acme/fixture' })),
      file('tools/fixture/index.ts', ''),
      file('packages/a/src/x.ts', "import '@acme/fixture';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'external', packageName: '@acme/fixture' },
    ]);
  });

  it('round-trips prototype-like names as workspace packages and dependencies', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        '{"name":"root","workspaces":["packages/*"],"dependencies":{"__proto__":"1.0.0"}}',
      ),
      file('packages/ctor/package.json', JSON.stringify({ name: 'constructor' })),
      file('packages/ctor/index.ts', ''),
      file('packages/proto/src/a.ts', "import 'constructor';\n"),
    ]);

    expect(result.dependencies.map((dep) => dep.name)).toEqual(['__proto__']);
    expect(packageRows(result)).toContainEqual([
      'npm',
      'npm',
      'constructor',
      'packages/ctor',
      'packages/ctor/package.json',
    ]);
    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'packages/ctor', targetPath: 'packages/ctor/index.ts' },
    ]);
  });

  it('resolves a workspace package when no tsconfig alias matches', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '~/*': ['./src/*'] } } })),
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/ui/package.json', JSON.stringify({ name: '@acme/ui' })),
      file('packages/ui/src/index.ts', ''),
      file('apps/web/src/a.ts', "import '@acme/ui';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'packages/ui', targetPath: 'packages/ui/src/index.ts' },
    ]);
  });

  it('lets a matching tsconfig alias win over a workspace package of the same name', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'tsconfig.json',
        JSON.stringify({ compilerOptions: { paths: { '@acme/ui': ['./ui-alias.ts'] } } }),
      ),
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/ui/package.json', JSON.stringify({ name: '@acme/ui' })),
      file('packages/ui/src/index.ts', ''),
      file('ui-alias.ts', ''),
      file('apps/web/src/a.ts', "import '@acme/ui';\n"),
    ]);

    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'file', targetPath: 'ui-alias.ts' },
    ]);
  });
});

describe('workspace exports map limits', () => {
  function exportsKeys(count: number): Record<string, string> {
    const exportsMap: Record<string, string> = {};
    for (let index = 0; index < count; index += 1) {
      exportsMap[`./s${index}`] = `./src/s${index}.ts`;
    }
    return exportsMap;
  }

  it('caps a package exports map at 1,000 keys with one exports_capped diagnostic', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file(
        'packages/big/package.json',
        JSON.stringify({ name: 'big', exports: exportsKeys(1_100) }),
      ),
      file('packages/big/src/s0.ts', ''),
      file('packages/big/src/s999.ts', ''),
      file('apps/x.ts', "import 'big/s0';\nimport 'big/s999';\nimport 'big/s1050';\n"),
    ]);

    expect(result.truncated).toBe(true);
    expect(
      result.diagnostics.filter((diag) => diag.code === 'exports_capped').map((diag) => diag.path),
    ).toEqual(['packages/big/package.json']);
    expect(resolutionsOf(result.importReferences)).toEqual([
      { kind: 'workspace', packageRootPath: 'packages/big', targetPath: 'packages/big/src/s0.ts' },
      {
        kind: 'workspace',
        packageRootPath: 'packages/big',
        targetPath: 'packages/big/src/s999.ts',
      },
      { kind: 'workspace', packageRootPath: 'packages/big' },
    ]);
  });

  it('resolves 5,000 subpath imports against a 1,000-key exports map in linear time', async () => {
    const engine = await loadTestEngine();
    const files = [
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file(
        'packages/big/package.json',
        JSON.stringify({ name: 'big', exports: exportsKeys(1_000) }),
      ),
      file('packages/big/src/s0.ts', ''),
      file('packages/big/src/s999.ts', ''),
    ];
    const lines: string[] = [];
    for (let index = 0; index < 5_000; index += 1) lines.push(`import 'big/s${index % 1_000}';`);
    files.push(file('apps/x.ts', lines.join('\n')));

    const start = performance.now();
    const result = await engine.parseSnapshot(files);
    const elapsed = performance.now() - start;

    expect(result.importReferences).toHaveLength(5_000);
    expect(result.diagnostics.some((diag) => diag.code === 'exports_capped')).toBe(false);
    expect(elapsed).toBeLessThan(2_000);
  });
});
