import { describe, expect, it } from 'bun:test';
import type { ImportReference } from '../index';
import { file, loadTestEngine } from './fixtures';

function resolutions(
  references: readonly ImportReference[],
): Array<[string, number, string | null, string]> {
  return references.map((ref) => {
    const target =
      ref.resolution.kind === 'file'
        ? ref.resolution.targetPath
        : ref.resolution.kind === 'external'
          ? `external:${ref.resolution.packageName}`
          : ref.resolution.kind;
    return [ref.specifier, ref.line, target, ref.resolution.kind];
  });
}

describe('Python ImportReference extraction', () => {
  it('records import, from-import, and relative statements with line numbers', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'pkg/mod.py',
        [
          'import os',
          'import a.b as ab, c',
          'from . import sibling',
          'from .. import parent_mod',
          'from .pkg.mod import thing',
          'from a.b import x, y',
          'from __future__ import annotations',
          'from . import *',
          'from lib import *',
        ].join('\n'),
      ),
      file('pkg/sibling.py', ''),
      file('pkg/pkg/mod.py', ''),
      file('pkg/__init__.py', ''),
      file('parent_mod.py', ''),
      file('a/b.py', ''),
      file('lib.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['os', 1, 'external:os', 'external'],
      ['a.b', 2, 'a/b.py', 'file'],
      ['c', 2, 'external:c', 'external'],
      ['.sibling', 3, 'pkg/sibling.py', 'file'],
      ['..parent_mod', 4, 'parent_mod.py', 'file'],
      ['.pkg.mod', 5, 'pkg/pkg/mod.py', 'file'],
      ['a.b', 6, 'a/b.py', 'file'],
      ['.', 8, 'pkg/__init__.py', 'file'],
      ['lib', 9, 'lib.py', 'file'],
    ]);
    expect(result.importReferences.every((ref) => !ref.typeOnly)).toBe(true);
    expect(result.fileMetrics.find((metric) => metric.path === 'pkg/mod.py')?.importCount).toBe(8);
  });

  it('marks relative imports that climb above the repo root unresolved, not external', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('mod.py', 'from .. import escape\n'),
      file('pkg/mod.py', 'from ...deep import x\n'),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['..escape', 1, 'unresolved', 'unresolved'],
      ['...deep', 1, 'unresolved', 'unresolved'],
    ]);
  });

  it('falls back to the package __init__.py when a from . import name is not a module', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pkg/mod.py', 'from . import helper\nfrom . import name_from_init\n'),
      file('pkg/helper.py', ''),
      file('pkg/__init__.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['.helper', 1, 'pkg/helper.py', 'file'],
      ['.name_from_init', 2, 'pkg/__init__.py', 'file'],
    ]);
  });

  it('keeps a relative import with no module and no package __init__.py unresolved', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('pkg/mod.py', 'from . import missing\n')]);

    expect(resolutions(result.importReferences)).toEqual([
      ['.missing', 1, 'unresolved', 'unresolved'],
    ]);
  });

  it('does not fall back to __init__.py for an explicit from .missing import', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('pkg/mod.py', 'from .missing import value\n'),
      file('pkg/__init__.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['.missing', 1, 'unresolved', 'unresolved'],
    ]);
  });

  it('marks a relative import from a file at a source root with no __init__.py unresolved', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('main.py', 'from . import sibling\n'),
      file('sibling.py', ''),
      file('src/nested.py', 'from . import sibling\n'),
      file('src/sibling.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['.sibling', 1, 'unresolved', 'unresolved'],
      ['.sibling', 1, 'unresolved', 'unresolved'],
    ]);
  });

  it('prefers foo/__init__.py over foo.py for absolute and relative imports', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('main.py', 'import foo\n'),
      file('foo.py', ''),
      file('foo/__init__.py', ''),
      file('pkg/mod.py', 'from . import bar\n'),
      file('pkg/__init__.py', ''),
      file('pkg/bar.py', ''),
      file('pkg/bar/__init__.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['foo', 1, 'foo/__init__.py', 'file'],
      ['.bar', 1, 'pkg/bar/__init__.py', 'file'],
    ]);
  });

  it('strips whitespace inside dotted import names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('main.py', 'import pkg . sub\nfrom pkg . sub import x\n'),
      file('pkg/sub.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['pkg.sub', 1, 'pkg/sub.py', 'file'],
      ['pkg.sub', 2, 'pkg/sub.py', 'file'],
    ]);
  });
});

describe('Python absolute import resolution', () => {
  it('resolves through the repo root, src/, and nested project roots, longest module path first', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'app/main.py',
        [
          'import shared.util',
          'import api.models',
          'import webapp.views',
          'import app.routes',
          'import missing.thing',
        ].join('\n'),
      ),
      file('src/shared/util.py', ''),
      file('src/app/routes.py', ''),
      file('app.py', ''),
      file('packages/api/pyproject.toml', '[project]\nname = "api"\n'),
      file('packages/api/api/models.py', ''),
      file('web/setup.py', ''),
      file('web/webapp/views.py', ''),
    ]);

    expect(resolutions(result.importReferences)).toEqual([
      ['shared.util', 1, 'src/shared/util.py', 'file'],
      ['api.models', 2, 'packages/api/api/models.py', 'file'],
      ['webapp.views', 3, 'web/webapp/views.py', 'file'],
      ['app.routes', 4, 'src/app/routes.py', 'file'],
      ['missing.thing', 5, 'external:missing', 'external'],
    ]);
  });

  it('caps the source roots, sets truncated, and keeps resolving from the kept roots', async () => {
    const engine = await loadTestEngine();
    const files = [file('main.py', 'import p000.module\n')];
    for (let index = 0; index < 150; index += 1) {
      const project = `projects/p${String(index).padStart(3, '0')}`;
      files.push(file(`${project}/pyproject.toml`, '[project]\nname = "x"\n'));
    }
    files.push(file('projects/p000/p000/module.py', ''));

    const result = await engine.parseSnapshot(files);

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('source_roots_capped');
    expect(resolutions(result.importReferences)).toEqual([
      ['p000.module', 1, 'projects/p000/p000/module.py', 'file'],
    ]);
  });

  it('does not spend source-root slots on duplicate root and src project roots', async () => {
    const engine = await loadTestEngine();
    const files = [
      file('main.py', 'import p000.module\n'),
      file('pyproject.toml', '[project]\nname = "root"\n'),
    ];
    for (let index = 0; index < 98; index += 1) {
      const project = `projects/p${String(index).padStart(3, '0')}`;
      files.push(file(`${project}/pyproject.toml`, '[project]\nname = "x"\n'));
    }
    files.push(file('projects/p000/p000/module.py', ''));

    const result = await engine.parseSnapshot(files);

    expect(result.truncated).toBe(false);
    expect(result.diagnostics.map((diag) => diag.code)).not.toContain('source_roots_capped');
    expect(resolutions(result.importReferences)).toEqual([
      ['p000.module', 1, 'projects/p000/p000/module.py', 'file'],
    ]);
  });

  it('resolves a 500 KB file of 64-segment imports across 100 roots in under 10 s', async () => {
    const engine = await loadTestEngine();
    const files = [];
    for (let index = 0; index < 98; index += 1) {
      const project = `projects/p${String(index).padStart(3, '0')}`;
      files.push(file(`${project}/pyproject.toml`, '[project]\nname = "x"\n'));
    }
    const tail = Array.from({ length: 63 }, () => 'a').join('.');
    const lines = Array.from({ length: 3_800 }, (_unused, index) => `import s${index}.${tail}`);
    files.push(file('main.py', lines.join('\n')));

    const start = performance.now();
    const result = await engine.parseSnapshot(files);
    const elapsed = performance.now() - start;

    expect(result.importReferences).toHaveLength(3_800);
    expect(elapsed).toBeLessThan(10_000);
  });

  it('cuts an overlong Python specifier to 1,024 characters and resolves it as unresolved', async () => {
    const engine = await loadTestEngine();
    const long = `pkg.${'a'.repeat(1100)}`;
    const result = await engine.parseSnapshot([file('main.py', `import ${long}\n`)]);

    expect(result.importReferences[0]?.specifier.length).toBe(1024);
    expect(result.importReferences[0]?.resolution).toEqual({ kind: 'unresolved' });
    expect(result.diagnostics.map((diag) => diag.code)).toContain('specifier_too_long');
  });

  it('does not search more than 64 dotted segments for an absolute import', async () => {
    const engine = await loadTestEngine();
    const longSegments = Array.from({ length: 512 }, () => 'a');
    const prefix = longSegments.slice(0, 64).join('/');

    const result = await engine.parseSnapshot([
      file('main.py', `import ${longSegments.join('.')}\n`),
      file(`${prefix}.py`, ''),
    ]);

    expect(result.importReferences[0]?.resolution).toEqual({ kind: 'unresolved' });
  });
});
