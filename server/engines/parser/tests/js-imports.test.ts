import { describe, expect, it } from 'bun:test';
import type { ImportReference } from '../index';
import { file, loadTestEngine } from './fixtures';

async function importsOf(path: string, content: string): Promise<ImportReference[]> {
  const engine = await loadTestEngine();
  const result = await engine.parseSnapshot([file(path, content)]);
  return [...result.importReferences];
}

describe('TS/JS ImportReference extraction', () => {
  it('records import type and inline type specifiers as typeOnly', async () => {
    const refs = await importsOf(
      'src/a.ts',
      "import type { A } from './types';\nimport { b, type C } from './b';\nimport { d } from './d';\n",
    );

    expect(refs.map((ref) => [ref.specifier, ref.line, ref.typeOnly])).toEqual([
      ['./types', 1, true],
      ['./b', 2, false],
      ['./d', 3, false],
    ]);
  });

  it('keeps a value default binding even when every named specifier is type-only', async () => {
    const refs = await importsOf(
      'src/a.ts',
      "import React, { type FC } from 'react';\nconst y = value as import('./c').T;\n",
    );

    expect(refs.map((ref) => [ref.specifier, ref.typeOnly])).toEqual([
      ['react', false],
      ['./c', true],
    ]);
  });

  it('treats an import with only type specifiers as typeOnly', async () => {
    const refs = await importsOf('src/a.ts', "import { type A, type B } from './types';\n");

    expect(refs.map((ref) => [ref.specifier, ref.typeOnly])).toEqual([['./types', true]]);
  });

  it('keeps a runtime dynamic import on the value side of a cast', async () => {
    const refs = await importsOf('src/a.ts', "const p = import('./lazy') as Promise<unknown>;\n");

    expect(refs.map((ref) => [ref.specifier, ref.typeOnly])).toEqual([['./lazy', false]]);
  });

  it('records require and export-star and named re-exports with line numbers', async () => {
    const refs = await importsOf(
      'src/index.js',
      "const x = require('./x');\nexport * from './star';\nexport { y } from './y';\n",
    );

    expect(refs.map((ref) => [ref.specifier, ref.line])).toEqual([
      ['./x', 1],
      ['./star', 2],
      ['./y', 3],
    ]);
  });

  it('records a string-literal dynamic import and marks import(variable) unresolved', async () => {
    const refs = await importsOf(
      'src/lazy.ts',
      "const a = await import('./lazy-a');\nconst name = './b';\nconst c = import(name);\n",
    );

    const literal = refs.find((ref) => ref.specifier === './lazy-a');
    expect(literal?.resolution.kind).toBe('unresolved');
    const variable = refs.find((ref) => ref.line === 3);
    expect(variable?.resolution).toEqual({ kind: 'unresolved' });
  });

  it('counts unique specifiers in importCount and keeps duplicate references', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/dup.ts', "import './same';\nimport './same';\nexport * from './other';\n"),
    ]);

    expect(result.importReferences).toHaveLength(3);
    const [metric] = result.fileMetrics;
    expect(metric?.importCount).toBe(2);
    expect(metric?.exportCount).toBe(1);
  });
});

describe('relative resolution', () => {
  it('resolves extensionless and index specifiers through the candidate order', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/app.ts', "import './lib';\nimport './dir';\nimport '../shared/util';\n"),
      file('src/lib.tsx', ''),
      file('src/dir/index.ts', ''),
      file('shared/util.js', ''),
    ]);

    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'file', targetPath: 'src/lib.tsx' },
      { kind: 'file', targetPath: 'src/dir/index.ts' },
      { kind: 'file', targetPath: 'shared/util.js' },
    ]);
  });

  it('maps .js specifiers back to TypeScript sources', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/main.ts', "import './feature.js';\nimport './cfg.mjs';\n"),
      file('src/feature.ts', ''),
      file('src/cfg.mts', ''),
    ]);

    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'file', targetPath: 'src/feature.ts' },
      { kind: 'file', targetPath: 'src/cfg.mts' },
    ]);
  });

  it('marks a relative specifier that climbs above the repo root unresolved', async () => {
    const refs = await importsOf('src/a.ts', "import '../../../escape';\n");

    expect(refs[0]?.resolution).toEqual({ kind: 'unresolved' });
  });

  it('marks bare specifiers external with the package name', async () => {
    const refs = await importsOf(
      'src/a.ts',
      "import 'react';\nimport 'react-dom/client';\nimport '@scope/pkg/sub';\n",
    );

    expect(refs.map((ref) => ref.resolution)).toEqual([
      { kind: 'external', packageName: 'react' },
      { kind: 'external', packageName: 'react-dom' },
      { kind: 'external', packageName: '@scope/pkg' },
    ]);
  });

  it('records an overlong specifier as unresolved, cut to 1,024 characters', async () => {
    const long = `./${'a'.repeat(1100)}`;
    const refs = await importsOf('src/a.ts', `import '${long}';\n`);

    expect(refs[0]?.specifier.length).toBe(1024);
    expect(refs[0]?.resolution).toEqual({ kind: 'unresolved' });
  });

  it('decodes JS string escapes in specifiers and falls back to raw text on a bad escape', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'src/a.ts',
        [
          "import './\\u0061pp';",
          "import './\\x62ase';",
          "import './esc\\\\aped';",
          "import './br\\u{41}ced';",
          "import './ba\\u12';",
          "import './oct\\1al';",
        ].join('\n'),
      ),
      file('src/app.ts', ''),
      file('src/base.ts', ''),
    ]);

    expect(result.importReferences.map((ref) => ref.specifier)).toEqual([
      './app',
      './base',
      './esc\\aped',
      './brAced',
      './ba\\u12',
      './oct\\1al',
    ]);
    expect(result.importReferences[0]?.resolution).toEqual({
      kind: 'file',
      targetPath: 'src/app.ts',
    });
    expect(result.importReferences[1]?.resolution).toEqual({
      kind: 'file',
      targetPath: 'src/base.ts',
    });
  });
});

describe('FileMetrics', () => {
  it('scores with v3 weights, capping each term at 1', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('a.ts', 'export const x = 1;\n')]);

    const [metric] = result.fileMetrics;
    expect(metric?.loc).toBe(1);
    expect(metric?.complexityScore).toBeCloseTo((1 / 2000) * 0.5 + (1 / 50) * 0.2, 10);
  });

  it('gives non-source text files line counts and zero imports', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('notes.md', 'one\ntwo\nthree')]);

    expect(result.fileMetrics).toEqual([
      {
        path: 'notes.md',
        loc: 3,
        importCount: 0,
        exportCount: 0,
        complexityScore: 0.5 * (3 / 2000),
      },
    ]);
  });
});

describe('Dockerfile manifest', () => {
  it('records FROM images as build dependencies and excludes build-stage aliases', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Dockerfile',
        'FROM node:22-alpine AS build\nRUN bun install\nFROM build AS test\nFROM oven/bun:1.4 AS run\n',
      ),
    ]);

    expect(result.dependencies.map((dep) => [dep.name, dep.versionSpec ?? null])).toEqual([
      ['node', '22-alpine'],
      ['oven/bun', '1.4'],
    ]);
    expect(result.dependencies.every((dep) => dep.ecosystem === 'docker')).toBe(true);
  });

  it('ignores FROM lines inside a heredoc body', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file(
        'Dockerfile',
        [
          'FROM alpine:3.20',
          'RUN <<EOF',
          'FROM attacker:9',
          'EOF',
          'RUN <<-"END"',
          '\tFROM evil:1',
          '\tEND',
          'FROM node:22',
        ].join('\n'),
      ),
    ]);

    expect(result.dependencies.map((dep) => dep.name)).toEqual(['alpine', 'node']);
  });

  it('honours a leading # escape directive for line continuation', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Dockerfile', '# escape=`\nFROM node:22 `\n  AS build\nFROM build\n'),
    ]);

    expect(result.dependencies.map((dep) => dep.name)).toEqual(['node']);
  });

  it('records a base image whose name equals its own stage alias', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('Dockerfile', 'FROM ubuntu AS ubuntu\nFROM ubuntu AS final\n'),
    ]);

    expect(result.dependencies.map((dep) => dep.name)).toEqual(['ubuntu']);
  });
});
