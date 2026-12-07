import { describe, expect, it } from 'bun:test';
import { file, loadTestEngine } from './fixtures';

const LONG_SPECIFIER = `./${'a'.repeat(1_100)}`;

describe('safety limits', () => {
  it('parses manifests before the budget stops source parsing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(
      [
        file('Dockerfile', 'FROM node:22\n'),
        file('go.work', 'go 1.22\n\nuse ./svc\n'),
        file('svc/go.mod', 'module example.com/svc\n\nrequire example.com/dep v1.0.0\n'),
        file('a.ts', "import './a';\n"),
        file('b.ts', "import './b';\n"),
      ],
      { parsedBytesBudget: 0 },
    );

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('parse_budget_exhausted');
    expect(result.importReferences).toEqual([]);
    expect(result.packages.map((pkg) => [pkg.manager, pkg.manifestPath])).toEqual([
      ['docker', 'Dockerfile'],
      ['go', 'svc/go.mod'],
    ]);
    expect(result.dependencies.map((dep) => [dep.manifestPath, dep.name])).toEqual([
      ['Dockerfile', 'node'],
      ['svc/go.mod', 'example.com/dep'],
    ]);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual([
      'Dockerfile',
      'a.ts',
      'b.ts',
      'go.work',
      'svc/go.mod',
    ]);
  });

  it('emits one dependencies_capped diagnostic per manifest', async () => {
    const engine = await loadTestEngine();
    const requirements = Array.from({ length: 2_001 }, (_unused, index) => `pkg${index}\n`).join(
      '',
    );
    const dependencies: Record<string, string> = {};
    for (let index = 0; index < 2_001; index += 1) dependencies[`dep-${index}`] = '1.0.0';

    const result = await engine.parseSnapshot([
      file('requirements.txt', requirements),
      file('package.json', JSON.stringify({ name: 'root', dependencies })),
    ]);

    const capped = result.diagnostics.filter((diag) => diag.code === 'dependencies_capped');
    expect(capped.map((diag) => diag.path)).toEqual(['package.json', 'requirements.txt']);
  });

  it('cuts overlong names to 1,024 characters with one name_too_long per manifest', async () => {
    const engine = await loadTestEngine();
    const long = 'a'.repeat(2_000);
    const workspaceName = 'b'.repeat(2_000);

    const result = await engine.parseSnapshot([
      file(
        'package.json',
        JSON.stringify({
          name: long,
          workspaces: ['packages/*'],
          dependencies: { [long]: '1.0.0' },
        }),
      ),
      file('packages/a/package.json', JSON.stringify({ name: workspaceName })),
      file('Cargo.toml', `[package]\nname = "${long}"\n`),
    ]);

    expect(result.packages.map((pkg) => pkg.name?.length)).toEqual([1_024, 1_024, 1_024]);
    expect(result.dependencies.map((dep) => dep.name.length)).toEqual([1_024]);
    expect(
      result.diagnostics.filter((diag) => diag.code === 'name_too_long').map((diag) => diag.path),
    ).toEqual(['Cargo.toml', 'package.json', 'packages/a/package.json']);
    expect(result.truncated).toBe(true);
  });

  it('drops imports beyond the per-file cap before resolving them', async () => {
    const engine = await loadTestEngine();
    const lines = Array.from({ length: 5_000 }, (_unused, index) => `import './m${index}';`);
    lines.push(`import './${'a'.repeat(1_100)}';`);

    const result = await engine.parseSnapshot([file('many.ts', lines.join('\n'))]);

    expect(result.importReferences).toHaveLength(5_000);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('imports_capped');
    expect(result.diagnostics.map((diag) => diag.code)).not.toContain('specifier_too_long');
  });

  it('emits parse_budget_exhausted once per leftover source file', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(
      [
        file('a.ts', "import './a';\n"),
        file('b.ts', "import './b';\n"),
        file('c.ts', "import './c';\n"),
      ],
      { parsedBytesBudget: 20 },
    );

    expect(result.importReferences.map((ref) => ref.fromPath)).toEqual(['a.ts']);
    expect(
      result.diagnostics
        .filter((diag) => diag.code === 'parse_budget_exhausted')
        .map((diag) => diag.path),
    ).toEqual(['b.ts', 'c.ts']);
  });

  it('ends an already-passed-deadline run without rejecting', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('a.ts', "import './a';\n")], {
      deadline: Date.now() - 1,
    });

    expect(result.truncated).toBe(true);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ path: 'a.ts', code: 'deadline_exceeded' }),
    );
    expect(result.importReferences).toEqual([]);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['a.ts']);
  });

  it('ends an already-aborted run without rejecting', async () => {
    const engine = await loadTestEngine();
    const controller = new AbortController();
    controller.abort();

    const result = await engine.parseSnapshot([file('a.ts', "import './a';\n")], {
      signal: controller.signal,
    });

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('aborted');
    expect(result.importReferences).toEqual([]);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['a.ts']);
  });

  it('caps ImportReferences per file at 5,000 with imports_capped', async () => {
    const engine = await loadTestEngine();
    const content = Array.from(
      { length: 5_001 },
      (_unused, index) => `import './m${index}';\n`,
    ).join('');

    const result = await engine.parseSnapshot([file('many.ts', content)]);

    expect(result.importReferences).toHaveLength(5_000);
    expect(result.importReferences[0]?.specifier).toBe('./m0');
    expect(result.importReferences.at(-1)?.specifier).toBe('./m4999');
    expect(result.fileMetrics[0]?.importCount).toBe(5_000);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('imports_capped');
    expect(result.truncated).toBe(true);
  });

  it('stops collecting raw imports just past the per-file cap in a dense file', async () => {
    const engine = await loadTestEngine();
    const content = Array.from(
      { length: 50_000 },
      (_unused, index) => `import './m${index}';\n`,
    ).join('');

    const start = performance.now();
    const result = await engine.parseSnapshot([file('dense.ts', content)]);
    const elapsed = performance.now() - start;

    expect(result.importReferences).toHaveLength(5_000);
    expect(result.importReferences[0]?.specifier).toBe('./m0');
    expect(result.diagnostics.map((diag) => diag.code)).toContain('imports_capped');
    expect(elapsed).toBeLessThan(1_000);
  });

  it('caps ImportReferences per run at 250,000 with one run-level imports_capped', async () => {
    const engine = await loadTestEngine();
    const dense = Array.from({ length: 5_001 }, () => `import 'zzz';\n`).join('');
    const files = Array.from({ length: 51 }, (_unused, index) => file(`m${index}.ts`, dense));

    const result = await engine.parseSnapshot(files);

    expect(result.importReferences).toHaveLength(250_000);
    expect(result.importReferences[0]?.specifier).toBe('zzz');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ path: null, code: 'imports_capped' }),
    );
    expect(
      result.diagnostics.filter((diag) => diag.code === 'imports_capped' && diag.path === null),
    ).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it('cuts overlong specifiers to 1,024 characters and marks the run truncated', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('a.ts', `import '${LONG_SPECIFIER}';\n`)]);

    expect(result.importReferences[0]?.specifier).toHaveLength(1_024);
    expect(result.importReferences[0]?.resolution).toEqual({ kind: 'unresolved' });
    expect(result.diagnostics.map((diag) => diag.code)).toContain('specifier_too_long');
    expect(result.truncated).toBe(true);
  });

  it('caps Dependencies per manifest at 2,000 with dependencies_capped', async () => {
    const engine = await loadTestEngine();
    const content = Array.from({ length: 2_001 }, (_unused, index) => `pkg${index}\n`).join('');

    const result = await engine.parseSnapshot([file('requirements.txt', content)]);

    expect(result.dependencies).toHaveLength(2_000);
    expect(result.dependencies[0]?.name).toBe('pkg0');
    expect(result.dependencies.some((dep) => dep.name === 'pkg1999')).toBe(true);
    expect(result.dependencies.some((dep) => dep.name === 'pkg2000')).toBe(false);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('dependencies_capped');
    expect(result.truncated).toBe(true);
  });

  it('caps diagnostics at 10,000 then appends one diagnostics_capped entry', async () => {
    const engine = await loadTestEngine();
    const files = Array.from({ length: 10_001 }, (_unused, index) =>
      file(`m${index}/requirements.txt`, '!bad\n'),
    );

    const result = await engine.parseSnapshot(files);

    expect(result.diagnostics).toHaveLength(10_001);
    expect(result.diagnostics[0]).toMatchObject({
      path: null,
      code: 'diagnostics_capped',
    });
    expect(result.diagnostics.slice(1).every((diag) => diag.code === 'manifest_malformed')).toBe(
      true,
    );
    expect(result.truncated).toBe(true);
  });

  it('returns an empty, well-formed result for an all-binary snapshot', async () => {
    const engine = await loadTestEngine();

    const result = await engine.parseSnapshot([
      file('image.png', null),
      file('archive.tar.gz', null),
      file('lib.wasm', null),
    ]);

    expect(result).toEqual({
      importReferences: [],
      packages: [],
      dependencies: [],
      fileMetrics: [],
      diagnostics: [],
      truncated: false,
    });
  });

  it('produces byte-identical output for a mixed-language fixture', async () => {
    const engine = await loadTestEngine();
    const files = [
      file('src/b.ts', "import './a';\nexport * from './c';\n"),
      file('src/a.ts', "import type { X } from './c';\nexport const a = 1;\n"),
      file('src/c.ts', 'export const c = 1;\n'),
      file('pkg/mod.py', 'from .helper import value\n'),
      file('pkg/helper.py', 'value = 1\n'),
      file('cmd/main.go', 'package main\n\nimport (\n\t"example.com/m/internal/util"\n)\n'),
      file('internal/util/util.go', 'package util\n'),
      file('go.mod', 'module example.com/m\n\nrequire example.com/dep v1.0.0\n'),
      file('requirements.txt', 'requests==2.0\n'),
      file('Dockerfile', 'FROM node:22\n'),
    ];

    const first = JSON.stringify(await engine.parseSnapshot(files));
    const second = JSON.stringify(await engine.parseSnapshot([...files].reverse()));

    expect(second).toBe(first);
  });
});
