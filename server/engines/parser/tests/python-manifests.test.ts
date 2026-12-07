import { describe, expect, it } from 'bun:test';
import type { Dependency } from '../index';
import { file, loadTestEngine } from './fixtures';

function rows(dependencies: readonly Dependency[]): Array<[string, string | null, string, string]> {
  return dependencies.map((dep) => [dep.name, dep.versionSpec ?? null, dep.kind, dep.manifestPath]);
}

describe('pyproject.toml dependencies', () => {
  it('records PEP 621, PEP 735, and Poetry dependencies with their kind and versionSpec', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        [
          '[project]',
          'name = "demo"',
          'dependencies = [',
          '  "requests>=2.31.0",',
          '  "uvicorn[standard]>=0.30",',
          '  "importlib-metadata; python_version < \\"3.8\\"",',
          ']',
          '[project.optional-dependencies]',
          'gui = ["PyQt6>=6.6", "requests[socks]"]',
          '[dependency-groups]',
          'test = ["pytest>=8", "coverage[toml]"]',
          'lint = ["ruff==0.6.9"]',
          'dev = ["pytest>=8", { include-group = "lint" }]',
          '[tool.poetry.dependencies]',
          'python = "^3.10"',
          'tomli = { version = "^2.0", markers = "python_version < \'3.11\'" }',
          '[tool.poetry.dev-dependencies]',
          'pytest-mock = "^3.14"',
          '[tool.poetry.group.docs.dependencies]',
          'sphinx = "^7.0"',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['PyQt6', '>=6.6', 'optional', 'pyproject.toml'],
      ['coverage', null, 'dev', 'pyproject.toml'],
      ['importlib-metadata', null, 'prod', 'pyproject.toml'],
      ['pytest', '>=8', 'dev', 'pyproject.toml'],
      ['pytest-mock', '^3.14', 'dev', 'pyproject.toml'],
      ['requests', null, 'optional', 'pyproject.toml'],
      ['requests', '>=2.31.0', 'prod', 'pyproject.toml'],
      ['ruff', '==0.6.9', 'dev', 'pyproject.toml'],
      ['sphinx', '^7.0', 'dev', 'pyproject.toml'],
      ['tomli', '^2.0', 'prod', 'pyproject.toml'],
      ['uvicorn', '>=0.30', 'prod', 'pyproject.toml'],
    ]);
    expect(result.dependencies.every((dep) => dep.ecosystem === 'pip')).toBe(true);
    expect(result.dependencies.every((dep) => dep.packageRootPath === '')).toBe(true);
  });

  it('scopes a nested pyproject.toml Dependency to its own directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('packages/api/pyproject.toml', '[project]\ndependencies = ["fastapi>=0.115"]\n'),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['fastapi', '>=0.115', 'prod', 'packages/api/pyproject.toml'],
    ]);
    expect(result.dependencies[0]?.packageRootPath).toBe('packages/api');
  });

  it('marks Poetry optional dependencies and tolerates Temporal values', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        [
          '[tool.poetry]',
          'name = "demo"',
          'when = 2026-12-07T00:00:00Z',
          '[tool.poetry.dependencies]',
          'click = { version = "^8.1", optional = true }',
          'local = { path = "../local" }',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['click', '^8.1', 'optional', 'pyproject.toml'],
      ['local', null, 'prod', 'pyproject.toml'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('tolerates integers above 2^53 and still reads dependencies', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        [
          '[tool.demo]',
          'big = 18446744073709551616',
          '[project]',
          'dependencies = ["requests>=2.31.0"]',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([['requests', '>=2.31.0', 'prod', 'pyproject.toml']]);
    expect(result.diagnostics).toEqual([]);
  });

  it('tolerates oversized negative integers and still reads dependencies', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        [
          '[tool.demo]',
          'small = -18446744073709551616',
          '[project]',
          'dependencies = ["requests>=2.31.0"]',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([['requests', '>=2.31.0', 'prod', 'pyproject.toml']]);
    expect(result.diagnostics).toEqual([]);
  });

  it('parses a triple-quoted string next to an oversized integer', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        [
          '[project]',
          'dependencies = ["requests>=2.31.0"]',
          '',
          '[tool.demo]',
          'd = """"12345678901234567890"""""',
          'big = 18446744073709551616',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([['requests', '>=2.31.0', 'prod', 'pyproject.toml']]);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks a dependency group that includes a missing group as malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pyproject.toml', '[dependency-groups]\ndev = [{ include-group = "missing" }]\n'),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      ['pyproject.toml', 'manifest_malformed'],
    ]);
  });

  it('marks a non-table tool as malformed', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('pyproject.toml', 'tool = "nope"\n')]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      ['pyproject.toml', 'manifest_malformed'],
    ]);
  });

  it('marks an invalid specifier clause as malformed and keeps the valid dependencies', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        ['[project]', 'dependencies = ["pkg>=1 invalid", "requests>=2"]'].join('\n'),
      ),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      ['pyproject.toml', 'manifest_malformed'],
    ]);
    expect(rows(result.dependencies)).toEqual([['requests', '>=2', 'prod', 'pyproject.toml']]);
  });

  it('round-trips prototype-like dependency names as ordinary names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pyproject.toml',
        [
          '[tool.poetry.dependencies]',
          '"__proto__" = "1.0"',
          'constructor = "2.0"',
          'prototype = "3.0"',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies).map((row) => row[0])).toEqual([
      '__proto__',
      'constructor',
      'prototype',
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('turns malformed TOML into manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pyproject.toml', '[project\ndependencies = ["requests"]\n'),
      file('requirements.txt', 'django>=4.2\n'),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'pyproject.toml',
      'manifest_malformed',
    ]);
    expect(rows(result.dependencies)).toEqual([['django', '>=4.2', 'prod', 'requirements.txt']]);
  });
});

describe('root Python Package', () => {
  it('creates the root Package from a root pyproject.toml and uses its project name', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pyproject.toml', '[project]\nname = "demo"\ndependencies = ["requests"]\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'pip',
        manager: 'pip',
        name: 'demo',
        rootPath: '',
        manifestPath: 'pyproject.toml',
      },
    ]);
  });

  it('falls back to a root requirements.txt when there is no pyproject.toml', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('requirements.txt', 'requests==2.31.0\n')]);

    expect(result.packages).toEqual([
      { ecosystem: 'pip', manager: 'pip', rootPath: '', manifestPath: 'requirements.txt' },
    ]);
  });

  it('prefers the root pyproject.toml Package over requirements.txt', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('requirements.txt', 'requests==2.31.0\n'),
      file('pyproject.toml', '[tool.poetry]\nname = "poetry-demo"\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'pip',
        manager: 'pip',
        name: 'poetry-demo',
        rootPath: '',
        manifestPath: 'pyproject.toml',
      },
    ]);
  });

  it('does not create a Package for a nested Python manifest', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('packages/api/pyproject.toml', '[project]\nname = "api"\n'),
      file('packages/api/requirements.txt', 'fastapi\n'),
    ]);

    expect(result.packages).toEqual([]);
  });
});

describe('requirements.txt dependencies', () => {
  it('records PEP 508 lines and records -r, -e paths, and option lines without following them', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'requirements.txt',
        [
          '# a comment',
          'requests==2.31.0  # inline comment',
          'uvicorn[standard]>=0.30',
          'flask; python_version >= "3.9"',
          '-r requirements-dev.txt',
          '--index-url https://example.com/simple',
          '-e git+https://example.com/repo.git#egg=editable-pkg',
          '-e .',
          '-e ./local',
          './local-wheel.whl',
          'https://example.com/pkg-1.0.tar.gz',
          'django (>=4.2,<5.0)',
          'cont\t==\t1.2',
          'direct @ https://example.com/direct-1.0.whl',
          'numpy==2.0.0 \\',
          '    --hash=sha256:deadbeef',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['--index-url', 'https://example.com/simple', 'prod', 'requirements.txt'],
      ['.', null, 'prod', 'requirements.txt'],
      ['./local', null, 'prod', 'requirements.txt'],
      ['cont', '==1.2', 'prod', 'requirements.txt'],
      ['direct', 'https://example.com/direct-1.0.whl', 'prod', 'requirements.txt'],
      ['django', '>=4.2,<5.0', 'prod', 'requirements.txt'],
      ['editable-pkg', null, 'prod', 'requirements.txt'],
      ['flask', null, 'prod', 'requirements.txt'],
      ['numpy', '==2.0.0', 'prod', 'requirements.txt'],
      ['requests', '==2.31.0', 'prod', 'requirements.txt'],
      ['requirements-dev.txt', null, 'prod', 'requirements.txt'],
      ['uvicorn', '>=0.30', 'prod', 'requirements.txt'],
    ]);
    expect(
      result.dependencies
        .filter((dep) => dep.reference !== undefined)
        .map((dep) => [dep.name, dep.reference]),
    ).toEqual([
      ['--index-url', 'option'],
      ['.', 'editable'],
      ['./local', 'editable'],
      ['editable-pkg', 'editable'],
      ['requirements-dev.txt', 'requirements'],
    ]);
    expect(result.dependencies.every((dep) => dep.ecosystem === 'pip')).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('joins 170,000 continuation lines in linear time', async () => {
    const engine = await loadTestEngine();
    const lines = Array.from({ length: 170_000 }, (_unused, index) =>
      index === 169_999 ? `dep${index}` : `dep${index}\\`,
    );

    const start = performance.now();
    const result = await engine.parseSnapshot([file('requirements.txt', lines.join('\n'))]);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(1_000);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });

  it('joins backslash continuations before parsing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('requirements.txt', 'requests==2.31.0,\\\n    <3.0\n'),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['requests', '==2.31.0,<3.0', 'prod', 'requirements.txt'],
    ]);
  });

  it('reports a line that is not a requirement and keeps the other lines', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('requirements.txt', '!!! not a requirement\ndjango>=4.2\n'),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      ['requirements.txt', 'manifest_malformed'],
    ]);
    expect(rows(result.dependencies)).toEqual([['django', '>=4.2', 'prod', 'requirements.txt']]);
  });

  it('treats a bare @ with no URL as malformed, not a dependency', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('requirements.txt', 'foo @\ndjango>=4.2\n')]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      ['requirements.txt', 'manifest_malformed'],
    ]);
    expect(rows(result.dependencies)).toEqual([['django', '>=4.2', 'prod', 'requirements.txt']]);
  });

  it('splits a direct-URL marker only on whitespace + ; and keeps a ; inside the URL', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'requirements.txt',
        'pkg @ https://example.com/a;b.whl\ndirect @ https://example.com/d.whl ; python_version >= "3.8"\n',
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['direct', 'https://example.com/d.whl', 'prod', 'requirements.txt'],
      ['pkg', 'https://example.com/a;b.whl', 'prod', 'requirements.txt'],
    ]);
  });

  it('dedupes on the PEP 503 normalized name but keeps the declared name', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('requirements.txt', 'Foo_Bar>=1.0\nfoo-bar>=1.0\n'),
    ]);

    expect(rows(result.dependencies)).toEqual([['Foo_Bar', '>=1.0', 'prod', 'requirements.txt']]);
  });

  it('strips the space-separated --hash form', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('requirements.txt', 'numpy==2.0.0 --hash sha256:deadbeef\n'),
    ]);

    expect(rows(result.dependencies)).toEqual([['numpy', '==2.0.0', 'prod', 'requirements.txt']]);
    expect(result.diagnostics).toEqual([]);
  });

  it('cuts a requirement line at the first per-requirement pip option', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'requirements.txt',
        [
          'pillow==9.0.0 --no-binary=:all:',
          'foo==1.0 --config-settings status.additional=1',
          'numpy==2.0.0 -i https://example.com/simple',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['foo', '==1.0', 'prod', 'requirements.txt'],
      ['numpy', '==2.0.0', 'prod', 'requirements.txt'],
      ['pillow', '==9.0.0', 'prod', 'requirements.txt'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects a specifier clause that is not operator plus version', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('requirements.txt', 'pkg>=1 invalid\ndjango>=4.2\n'),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      ['requirements.txt', 'manifest_malformed'],
    ]);
    expect(rows(result.dependencies)).toEqual([['django', '>=4.2', 'prod', 'requirements.txt']]);
  });
});

describe('requirements.txt VCS lines', () => {
  it('records the #egg name for a plain non-editable VCS line', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'requirements.txt',
        [
          'git+https://github.com/x/SomeProject.git#egg=SomeProject',
          '-e git+https://example.com/repo.git#egg=Other',
          '',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['Other', null, 'prod', 'requirements.txt'],
      ['SomeProject', null, 'prod', 'requirements.txt'],
    ]);
    expect(result.dependencies.map((dep) => [dep.name, dep.reference ?? null])).toEqual([
      ['Other', 'editable'],
      ['SomeProject', null],
    ]);
  });

  it('records the #egg name when the VCS scheme is not lower case', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'requirements.txt',
        [
          'GIT+HTTPS://example.com/x/One.git#egg=One',
          'Git+https://example.com/x/Two.git#egg=Two',
          'git+ssh://git@example.com/x/Three.git#egg=Three',
          'GIT+git@example.com:x/Four.git#egg=Four',
          '',
        ].join('\n'),
      ),
    ]);

    expect(rows(result.dependencies)).toEqual([
      ['Four', null, 'prod', 'requirements.txt'],
      ['One', null, 'prod', 'requirements.txt'],
      ['Three', null, 'prod', 'requirements.txt'],
      ['Two', null, 'prod', 'requirements.txt'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });
});
