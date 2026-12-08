import { describe, expect, it } from 'bun:test';
import type { Dependency, Package, ParsedSnapshot } from '../index';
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

function dependencyRows(result: ParsedSnapshot): unknown[] {
  return result.dependencies.map((dep: Dependency) => [
    dep.name,
    dep.kind,
    dep.versionSpec ?? null,
    dep.manifestPath,
    dep.packageRootPath,
  ]);
}

describe('package.json dependencies', () => {
  it('records every dependency table with its kind, version spec, manifest, and package', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        JSON.stringify({
          name: 'root',
          dependencies: { react: '^19.0.0' },
          devDependencies: { typescript: '7.0.2' },
          peerDependencies: { react: '>=18' },
          optionalDependencies: { fsevents: '~2.3.0' },
        }),
      ),
    ]);

    expect(dependencyRows(result)).toHaveLength(4);
    expect(dependencyRows(result)).toContainEqual(['react', 'prod', '^19.0.0', 'package.json', '']);
    expect(dependencyRows(result)).toContainEqual(['react', 'peer', '>=18', 'package.json', '']);
    expect(dependencyRows(result)).toContainEqual([
      'typescript',
      'dev',
      '7.0.2',
      'package.json',
      '',
    ]);
    expect(dependencyRows(result)).toContainEqual([
      'fsevents',
      'optional',
      '~2.3.0',
      'package.json',
      '',
    ]);
  });

  it('ties a workspace member dependency to the member package directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file(
        'packages/ui/package.json',
        JSON.stringify({ name: '@acme/ui', dependencies: { zod: '4' } }),
      ),
    ]);

    expect(dependencyRows(result)).toEqual([
      ['zod', 'prod', '4', 'packages/ui/package.json', 'packages/ui'],
    ]);
  });

  it('round-trips prototype-like dependency names as ordinary names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'package.json',
        '{"dependencies":{"__proto__":"1.0.0","constructor":"2.0.0"},"name":"root"}',
      ),
    ]);

    expect(dependencyRows(result).map((row) => (row as unknown[])[0])).toEqual([
      '__proto__',
      'constructor',
    ]);
  });

  it('caps dependencies per manifest and sets truncated with a diagnostic', async () => {
    const engine = await loadTestEngine();
    const dependencies: Record<string, string> = {};
    for (let index = 0; index < 2001; index += 1) dependencies[`dep-${index}`] = '1.0.0';
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', dependencies })),
    ]);

    expect(result.dependencies).toHaveLength(2000);
    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('dependencies_capped');
  });

  it('reports a malformed package.json as manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('package.json', '{"name": ')]);

    expect(result.packages).toEqual([]);
    expect(result.dependencies).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      path: 'package.json',
      code: 'manifest_malformed',
      message: expect.any(String),
    });
  });

  it('reports deeply nested package.json as manifest_malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('package.json', '['.repeat(100_000))]);

    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });

  it('reports a dependencies table with the wrong shape as manifest_malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', dependencies: [] })),
    ]);

    expect(result.dependencies).toEqual([]);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });

  it('excludes an undeclared nested manifest from Packages but keeps its Dependencies', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root' })),
      file(
        'tools/fixtures/package.json',
        JSON.stringify({ name: 'fixture', dependencies: { 'left-pad': '1.3.0' } }),
      ),
    ]);

    expect(packageRows(result)).toEqual([['npm', 'npm', 'root', '', 'package.json']]);
    expect(dependencyRows(result)).toEqual([
      ['left-pad', 'prod', '1.3.0', 'tools/fixtures/package.json', 'tools/fixtures'],
    ]);
  });

  it('records Dependencies of an undeclared nested manifest under a workspace root', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file('packages/a/package.json', JSON.stringify({ name: 'a' })),
      file(
        'tools/fixtures/package.json',
        JSON.stringify({ name: 'fixture', devDependencies: { vitest: '2.0.0' } }),
      ),
    ]);

    expect(packageRows(result).map((row) => (row as unknown[])[2])).toEqual(['root', 'a']);
    expect(dependencyRows(result)).toEqual([
      ['vitest', 'dev', '2.0.0', 'tools/fixtures/package.json', 'tools/fixtures'],
    ]);
  });

  it('caps dependency collection while parsing 200 large package.json manifests', async () => {
    const engine = await loadTestEngine();
    const dependencies: Record<string, string> = {};
    for (let index = 0; index < 20_000; index += 1) dependencies[`dep-${index}`] = '1.0.0';
    const content = JSON.stringify({ name: 'pkg', dependencies });
    const files = Array.from({ length: 200 }, (_unused, index) =>
      file(`m${index}/package.json`, content),
    );

    const start = performance.now();
    const result = await engine.parseSnapshot(files);
    const elapsed = performance.now() - start;

    expect(result.dependencies).toHaveLength(400_000);
    expect(result.diagnostics.filter((diag) => diag.code === 'dependencies_capped')).toHaveLength(
      200,
    );
    expect(elapsed).toBeLessThan(20_000);
  }, 30_000);
});
