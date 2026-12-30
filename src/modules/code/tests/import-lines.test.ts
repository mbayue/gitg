import { describe, expect, it } from 'bun:test';
import { githubFileUrl, importLines } from '@/modules/code';

const lines = (text: string, path: string, targets: readonly string[]): [number, string][] =>
  [
    ...importLines(
      text,
      path,
      targets.map((target, id) => ({ id, path: target })),
    ),
  ].map(([line, { target }]) => [line, target.path]);

describe('importLines', () => {
  it('finds relative, aliased and dynamic imports, also over several lines', () => {
    const text = [
      "import { Button } from '@components/Button';",
      'import {',
      '  fetchRepository,',
      "} from '../lib/api.js';",
      "import { useState } from 'react';",
      "const Late = lazy(() => import('./late'));",
      "export * from './parts';",
      "const config = require('./config.json');",
    ].join('\n');

    expect(
      lines(text, 'src/pages/App.tsx', [
        'src/components/Button.tsx',
        'src/lib/api.ts',
        'src/pages/late.tsx',
        'src/pages/parts/index.ts',
        'src/pages/config.json',
      ]),
    ).toEqual([
      [1, 'src/components/Button.tsx'],
      [4, 'src/lib/api.ts'],
      [6, 'src/pages/late.tsx'],
      [7, 'src/pages/parts/index.ts'],
      [8, 'src/pages/config.json'],
    ]);
  });

  it('reads Python, Java and Rust imports', () => {
    expect(
      lines(
        'from fastapi import FastAPI\nfrom .models import Repository\nfrom . import views\nimport app.db.session',
        'services/api/main.py',
        ['services/api/models.py', 'services/api/views.py', 'app/db/session.py'],
      ),
    ).toEqual([
      [2, 'services/api/models.py'],
      [3, 'services/api/views.py'],
      [4, 'app/db/session.py'],
    ]);
    expect(
      lines('package a;\nimport com.example.util.Text;', 'src/main/java/com/example/App.java', [
        'src/main/java/com/example/util/Text.java',
      ]),
    ).toEqual([[2, 'src/main/java/com/example/util/Text.java']]);
    expect(lines('pub mod engine;\nmod gone;', 'src/lib.rs', ['src/engine/mod.rs'])).toEqual([
      [1, 'src/engine/mod.rs'],
    ]);
  });

  it('says which words name the file', () => {
    const words = (text: string, path: string, target: string): string[] => {
      const all = text.split('\n');
      return [...importLines(text, path, [{ id: 0, path: target }])].map(([line, { from, to }]) =>
        (all[line - 1] ?? '').slice(from, to),
      );
    };
    expect(
      words("import x from 'x';\nimport api, { x } from './x.js';", 'src/a.ts', 'src/x.ts'),
    ).toEqual(['x', './x.js']);
    expect(words('from .models import models', 'api/main.py', 'api/models.py')).toEqual([
      '.models',
    ]);
    expect(words('from b import b', 'api/main.py', 'api/b.py')).toEqual(['b']);
    expect(words('from . import views', 'api/main.py', 'api/views.py')).toEqual(['views']);
    expect(words('from . import exported_name', 'api/main.py', 'api/__init__.py')).toEqual(['.']);
    expect(words('from . import views, helpers', 'api/main.py', 'api/helpers.py')).toEqual([
      'helpers',
    ]);
    expect(
      words('from .models import views, helpers', 'api/main.py', 'api/models/helpers.py'),
    ).toEqual(['helpers']);
    expect(words('pub mod engine;', 'src/lib.rs', 'src/engine.rs')).toEqual(['engine']);
    const rust = 'pub(in crate::model) mod el;';
    expect(importLines(rust, 'src/lib.rs', [{ id: 0, path: 'src/el.rs' }]).get(1)?.from).toBe(
      rust.lastIndexOf('el'),
    );
  });

  it('links the wildcard to its package and skips an unfinished import', () => {
    const wildcard = 'from . import   *';
    const text = `${wildcard}\nfrom . import    `;
    const target = { id: 0, path: 'api/__init__.py' };
    const found = importLines(text, 'api/main.py', [target]);
    expect([...found]).toEqual([
      [
        1,
        {
          target,
          from: wildcard.indexOf('*'),
          to: wildcard.length,
        },
      ],
    ]);
  });

  it('never guesses between two files, and points at nothing it does not know', () => {
    expect(
      lines("import { a } from '@x/util';", 'src/a.ts', ['src/one/util.ts', 'src/two/util.ts']),
    ).toEqual([]);
    expect(lines("import { a } from './b';", 'src/a.ts', [])).toEqual([]);
    expect(lines("import { a } from './missing';", 'src/a.ts', ['src/b.ts'])).toEqual([]);
    // The extension decides when the names are the same.
    expect(
      lines("import './Card.css';\nimport './Card.tsx';", 'src/a.ts', [
        'src/Card.css',
        'src/Card.tsx',
      ]),
    ).toEqual([
      [1, 'src/Card.css'],
      [2, 'src/Card.tsx'],
    ]);
  });

  it('handles bare carriage-return lines and stays quick on adversarial whitespace', () => {
    expect(lines("import './a';\rimport './b';", 'src/index.ts', ['src/a.ts', 'src/b.ts'])).toEqual(
      [
        [1, 'src/a.ts'],
        [2, 'src/b.ts'],
      ],
    );
    const padded = Array.from({ length: 200 }, () => `import${' '.repeat(900)}x`).join('\n');
    const start = performance.now();
    expect(lines(padded, 'src/index.ts', ['src/a.ts'])).toEqual([]);
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('githubFileUrl', () => {
  it('links to the commit, with every part of the path escaped', () => {
    const repository = { owner: 'mock', repo: 'gitg' };
    expect(githubFileUrl(repository, 'abc', 'src/a b#c.ts')).toBe(
      'https://github.com/mock/gitg/blob/abc/src/a%20b%23c.ts',
    );
    expect(githubFileUrl(repository, 'abc', 'src/a.ts', 12)).toBe(
      'https://github.com/mock/gitg/blob/abc/src/a.ts#L12',
    );
  });
});
