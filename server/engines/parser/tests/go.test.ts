import { describe, expect, it } from 'bun:test';
import { file, loadTestEngine } from './fixtures';

describe('go.mod manifest', () => {
  it('records require versions, // indirect marking, and replace directives', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'go.mod',
        [
          'module example.com/m',
          '',
          'go 1.22',
          '',
          'require (',
          '\texample.com/direct v1.2.3',
          '\texample.com/indirect v2.3.4 // indirect',
          ')',
          '',
          'require example.com/single v0.1.0',
          '',
          'replace example.com/direct => ../direct',
          'replace example.com/single => example.com/fork v1.5.0',
          '',
        ].join('\n'),
      ),
    ]);

    expect(
      result.dependencies.map((dep) => [
        dep.name,
        dep.versionSpec ?? null,
        dep.indirect ?? false,
        dep.replacedBy ?? null,
      ]),
    ).toEqual([
      ['example.com/direct', 'v1.2.3', false, '../direct'],
      ['example.com/indirect', 'v2.3.4', true, null],
      ['example.com/single', 'v0.1.0', false, 'example.com/fork v1.5.0'],
    ]);

    expect(result.dependencies.every((dep) => dep.ecosystem === 'go')).toBe(true);
    expect(result.dependencies.every((dep) => dep.manifestPath === 'go.mod')).toBe(true);
    expect(result.dependencies.every((dep) => dep.packageRootPath === '')).toBe(true);
  });

  it('reports one Package per go.work use member using each go.mod module path', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\n\nuse (\n\t./app\n\t./lib\n)\n'),
      file('app/go.mod', 'module example.com/app\n'),
      file('lib/go.mod', 'module example.com/lib\n'),
      file('app/main.go', 'package main\n'),
      file('lib/pkg/x.go', 'package pkg\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'go',
        manager: 'go',
        name: 'example.com/app',
        rootPath: 'app',
        manifestPath: 'app/go.mod',
      },
      {
        ecosystem: 'go',
        manager: 'go',
        name: 'example.com/lib',
        rootPath: 'lib',
        manifestPath: 'lib/go.mod',
      },
    ]);
  });

  it('reports a root Package for a single-module repository', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('go.mod', 'module example.com/m\n')]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'go',
        manager: 'go',
        name: 'example.com/m',
        rootPath: '',
        manifestPath: 'go.mod',
      },
    ]);
  });

  it('does not create a Package for a go.work use directory with no go.mod', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\n\nuse (\n\t./app\n\t./missing\n)\n'),
      file('app/go.mod', 'module example.com/app\n'),
      file('app/main.go', 'package main\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'go',
        manager: 'go',
        name: 'example.com/app',
        rootPath: 'app',
        manifestPath: 'app/go.mod',
      },
    ]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'go.work',
      'manifest_malformed',
    ]);
  });
});

describe('Go ImportReferences', () => {
  const sourceRoot = [
    'package main',
    '',
    'import "fmt"',
    '',
    'import (',
    '\t"example.com/m/internal/util"',
    '\talias "example.com/m/pkg/a"',
    '\t_ "example.com/m/pkg/blank"',
    '\t. "example.com/m/pkg/dot"',
    ')',
    '',
    'func main() {}',
    '',
  ].join('\n');

  it('extracts single, grouped, alias, blank, and dot imports with line numbers', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/m\n'),
      file('main.go', sourceRoot),
      file('internal/util/util.go', 'package util\n'),
      file('pkg/a/a.go', 'package a\n'),
      file('pkg/blank/b.go', 'package blank\n'),
      file('pkg/dot/d.go', 'package dot\n'),
    ]);

    expect(result.importReferences.map((ref) => [ref.specifier, ref.line, ref.typeOnly])).toEqual([
      ['fmt', 3, false],
      ['example.com/m/internal/util', 6, false],
      ['example.com/m/pkg/a', 7, false],
      ['example.com/m/pkg/blank', 8, false],
      ['example.com/m/pkg/dot', 9, false],
    ]);
    expect(result.importReferences.every((ref) => ref.fromPath === 'main.go')).toBe(true);
  });

  it('resolves imports under the module path to package directories and everything else external', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/m\n'),
      file('main.go', sourceRoot),
      file('internal/util/util.go', 'package util\n'),
      file('pkg/a/a.go', 'package a\n'),
      file('pkg/blank/b.go', 'package blank\n'),
      file('pkg/dot/d.go', 'package dot\n'),
    ]);

    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'external', packageName: 'fmt' },
      { kind: 'directory', targetPath: 'internal/util' },
      { kind: 'directory', targetPath: 'pkg/a' },
      { kind: 'directory', targetPath: 'pkg/blank' },
      { kind: 'directory', targetPath: 'pkg/dot' },
    ]);
    const [metric] = result.fileMetrics.filter((fileMetric) => fileMetric.path === 'main.go');
    expect(metric?.importCount).toBe(5);
  });

  it('resolves imports across go.work member module paths', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\n\nuse (\n\t./app\n\t./lib\n)\n'),
      file('app/go.mod', 'module example.com/app\n'),
      file('lib/go.mod', 'module example.com/lib\n'),
      file('app/main.go', 'package main\n\nimport "example.com/lib/pkg"\n'),
      file('lib/pkg/x.go', 'package pkg\n'),
    ]);

    const reference = result.importReferences.find(
      (ref) => ref.specifier === 'example.com/lib/pkg',
    );
    expect(reference?.resolution).toEqual({ kind: 'directory', targetPath: 'lib/pkg' });
  });

  it('marks an import of a module path prefix without a separator as external', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/a\n'),
      file('main.go', 'package main\n\nimport "example.com/ab/pkg"\n'),
    ]);

    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'external',
      packageName: 'example.com/ab/pkg',
    });
  });

  it('marks an import whose path after the module path has ., .., or empty segments unresolved', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('mods/sub/go.mod', 'module example.com/sub\n'),
      file(
        'mods/sub/main.go',
        [
          'package main',
          '',
          'import (',
          '\t"example.com/sub/../secret"',
          '\t"example.com/sub/./pkg"',
          '\t"example.com/sub//pkg"',
          '\t"example.com/sub/pkg"',
          ')',
          '',
        ].join('\n'),
      ),
      file('mods/secret/x.go', 'package secret\n'),
      file('mods/sub/pkg/x.go', 'package pkg\n'),
    ]);

    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'unresolved' },
      { kind: 'unresolved' },
      { kind: 'unresolved' },
      { kind: 'directory', targetPath: 'mods/sub/pkg' },
    ]);
  });

  it('captures the whole Go string literal and unquotes its escapes', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/m\n'),
      file(
        'main.go',
        [
          'package main',
          '',
          'import (',
          '\t"example.com/m/pkg\\x2fsub"',
          '\t"example.com/m/esc\\u0061ped"',
          '\t"example.com/m/back\\\\slash"',
          '\t"example.com/m/q\\"uote"',
          '\t`example.com/m/raw`',
          '\t"example.com/m/plain"',
          ')',
          '',
        ].join('\n'),
      ),
      file('pkg/sub/x.go', 'package sub\n'),
      file('esc/ped/x.go', 'package ped\n'),
      file('plain/x.go', 'package plain\n'),
    ]);

    expect(result.importReferences.map((ref) => ref.specifier)).toEqual([
      'example.com/m/pkg/sub',
      'example.com/m/escaped',
      'example.com/m/back\\slash',
      'example.com/m/q"uote',
      'example.com/m/raw',
      'example.com/m/plain',
    ]);
    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'directory',
      targetPath: 'pkg/sub',
    });
  });

  it('marks an import of a module directory with no Go files unresolved', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/m\n'),
      file(
        'main.go',
        'package main\n\nimport (\n\t"example.com/m/missing"\n\t"example.com/m/empty"\n)\n',
      ),
      file('empty/notes.md', 'no Go files here\n'),
    ]);

    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'unresolved' },
      { kind: 'unresolved' },
    ]);
  });

  it('keeps a \\U escape above U+10FFFF as written instead of dropping the imports', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/m\n'),
      file(
        'main.go',
        'package main\n\nimport (\n\t"example.com/m/x\\U00110000"\n\t"example.com/m/y"\n)\n',
      ),
      file('x/x.go', 'package x\n'),
      file('y/y.go', 'package y\n'),
    ]);

    expect(result.importReferences.map((ref) => ref.specifier)).toEqual([
      'example.com/m/x\\U00110000',
      'example.com/m/y',
    ]);
    expect(result.diagnostics.map((diag) => diag.code)).not.toContain('source_parse_failed');
  });
});

describe('malformed Go manifests', () => {
  it('turns malformed go.mod and go.work into manifest_malformed without throwing', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module\nrequire (\n'),
      file('go.work', 'use (\n\t./app\n'),
      file('app/x.go', 'package app\n'),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'go.mod',
      'manifest_malformed',
    ]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'go.work',
      'manifest_malformed',
    ]);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual([
      'app/x.go',
      'go.mod',
      'go.work',
    ]);
  });

  it('reports an unknown directive as manifest_malformed and skips it', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/m\nnonsense directive here\n'),
    ]);

    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
  });
});

describe('Go manifest edge cases', () => {
  it('records replace block directives, including a replace with no matching require', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'go.mod',
        [
          'module example.com/m',
          '',
          'require example.com/kept v1.0.0',
          '',
          'replace (',
          '\texample.com/kept => ../kept',
          '\texample.com/orphan => example.com/fork v2.0.0',
          ')',
          '',
        ].join('\n'),
      ),
    ]);

    expect(
      result.dependencies.map((dep) => [dep.name, dep.versionSpec ?? null, dep.replacedBy ?? null]),
    ).toEqual([
      ['example.com/kept', 'v1.0.0', '../kept'],
      ['example.com/orphan', null, 'example.com/fork v2.0.0'],
    ]);
  });

  it('matches a version-qualified replace only to the required version', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'go.mod',
        [
          'module example.com/m',
          '',
          'require example.com/direct v1.2.3',
          'require example.com/other v2.0.0',
          'require example.com/mismatch v3.0.0',
          '',
          'replace example.com/direct v9.9.9 => ../wrong',
          'replace example.com/direct v1.2.3 => ../exact',
          'replace example.com/other => ../unversioned',
          'replace example.com/mismatch v1.0.0 => ../nope',
          '',
        ].join('\n'),
      ),
    ]);

    expect(
      result.dependencies.map(
        (dep) => [dep.name, dep.versionSpec ?? null, dep.replacedBy ?? null] as const,
      ),
    ).toEqual([
      ['example.com/direct', 'v1.2.3', '../exact'],
      ['example.com/mismatch', 'v3.0.0', null],
      ['example.com/other', 'v2.0.0', '../unversioned'],
    ]);
  });

  it('accepts a quoted module path and a single-line go.work use directive', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\nuse ./app\n'),
      file('app/go.mod', 'module "example.com/app"\n'),
    ]);

    expect(result.packages).toEqual([
      {
        ecosystem: 'go',
        manager: 'go',
        name: 'example.com/app',
        rootPath: 'app',
        manifestPath: 'app/go.mod',
      },
    ]);
  });

  it('resolves an import of the module path itself to the module root directory', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\nuse ./app\n'),
      file('app/go.mod', 'module example.com/app\n'),
      file('app/main.go', 'package main\n\nimport "example.com/app"\n'),
    ]);

    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'directory',
      targetPath: 'app',
    });
  });

  it('accepts retract, tool, godebug, and ignore blocks and single-line forms', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'go.mod',
        [
          'module example.com/m',
          'go 1.23',
          'retract (',
          '\tv1.0.0',
          '\t[v1.1.0, v1.2.0]',
          ')',
          'retract v0.9.0',
          'tool (',
          '\texample.com/cmd/foo',
          ')',
          'tool example.com/cmd/bar',
          'godebug (',
          '\tdefault=go1.21',
          ')',
          'godebug old=go1.20',
          'ignore (',
          '\t./generated',
          ')',
          'ignore ./vendor',
        ].join('\n'),
      ),
    ]);

    expect(result.diagnostics).toEqual([]);
    expect(result.packages.map((pkg) => pkg.name)).toEqual(['example.com/m']);
  });

  it('marks a second module line malformed and keeps the first module path', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.mod', 'module example.com/first\nmodule example.com/second\n'),
    ]);

    expect(result.diagnostics.map((diag) => diag.code)).toContain('manifest_malformed');
    expect(result.packages.map((pkg) => pkg.name)).toEqual(['example.com/first']);
  });
});

describe('Go manifest names', () => {
  it('round-trips prototype-like names as ordinary names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'go.mod',
        'module __proto__\n\nrequire (\n\t__proto__ v1.0.0\n\tconstructor v2.0.0\n\tprototype v3.0.0\n)\n',
      ),
    ]);

    expect(result.packages.map((pkg) => pkg.name)).toEqual(['__proto__']);
    expect(result.dependencies.map((dep) => dep.name)).toEqual([
      '__proto__',
      'constructor',
      'prototype',
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('go.work caps', () => {
  it('caps use directives at 2,000 per go.work', async () => {
    const engine = await loadTestEngine();
    const allowedUses = [
      ...Array.from({ length: 1_999 }, (_unused, index) => `\t./use${index}`),
      '\t./real',
    ].join('\n');
    const cappedUses = [
      ...Array.from({ length: 2_000 }, (_unused, index) => `\t./use${index}`),
      '\t./real2',
    ].join('\n');

    const result = await engine.parseSnapshot([
      file('allowed/go.work', `go 1.22\n\nuse (\n${allowedUses}\n)\n`),
      file('allowed/real/go.mod', 'module example.com/real\n'),
      file('capped/go.work', `go 1.22\n\nuse (\n${cappedUses}\n)\n`),
      file('capped/real2/go.mod', 'module example.com/real2\n'),
    ]);

    expect(result.packages.map((pkg) => pkg.rootPath)).toEqual(['allowed/real']);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'capped/go.work',
      'dependencies_capped',
    ]);
    expect(
      result.diagnostics
        .filter((diag) => diag.code === 'dependencies_capped')
        .map((diag) => diag.path),
    ).toEqual(['capped/go.work']);
    expect(result.truncated).toBe(true);
  });

  it('caps replace directives at 2,000 per go.work', async () => {
    const engine = await loadTestEngine();
    const allowedReplaces = [
      ...Array.from(
        { length: 1_999 },
        (_unused, index) => `replace example.com/r${index} => ./r${index}`,
      ),
      'replace example.com/x => ./x',
    ].join('\n');
    const cappedReplaces = [
      ...Array.from(
        { length: 2_000 },
        (_unused, index) => `replace example.com/r${index} => ./r${index}`,
      ),
      'replace example.com/x => ./x',
    ].join('\n');

    const result = await engine.parseSnapshot([
      file('allowed/go.work', `go 1.22\n\nuse ./m\n\n${allowedReplaces}\n`),
      file('allowed/m/go.mod', 'module example.com/m\n\nrequire example.com/x v1.0.0\n'),
      file('capped/go.work', `go 1.22\n\nuse ./n\n\n${cappedReplaces}\n`),
      file('capped/n/go.mod', 'module example.com/n\n\nrequire example.com/x v1.0.0\n'),
    ]);

    expect(result.dependencies.map((dep) => [dep.manifestPath, dep.replacedBy ?? null])).toEqual([
      ['allowed/m/go.mod', './x'],
      ['capped/n/go.mod', null],
    ]);
    expect(
      result.diagnostics
        .filter((diag) => diag.code === 'dependencies_capped')
        .map((diag) => diag.path),
    ).toEqual(['capped/go.work']);
    expect(result.truncated).toBe(true);
  });
});

describe('go.work replace directives', () => {
  it('applies a go.work replace to a member go.mod requirement', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\n\nuse ./m\n\nreplace example.com/x => ./x\n'),
      file('m/go.mod', 'module example.com/m\n\nrequire example.com/x v1.0.0\n'),
      file('m/main.go', 'package main\n'),
    ]);

    expect(result.dependencies.map((dep) => [dep.name, dep.replacedBy ?? null])).toEqual([
      ['example.com/x', './x'],
    ]);
  });

  it('lets a go.work replace win over a go.mod replace', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('go.work', 'go 1.22\n\nuse ./m\n\nreplace example.com/x => ./x\n'),
      file(
        'm/go.mod',
        'module example.com/m\n\nrequire example.com/x v1.0.0\n\nreplace example.com/x => ../wrong\n',
      ),
      file('m/main.go', 'package main\n'),
    ]);

    expect(result.dependencies.map((dep) => [dep.name, dep.replacedBy ?? null])).toEqual([
      ['example.com/x', './x'],
    ]);
  });
});
