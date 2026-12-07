import { describe, expect, it } from 'bun:test';
import type { ParsedSnapshot } from '../index';
import { file, loadTestEngine } from './fixtures';

/**
 * A run is synchronous, so a real timer cannot abort mid-run. This signal arms
 * itself the first time the deferred resolution loop checks cancellation, which
 * is the only check that is not inside `stopIfCancelled` or `parseSource`.
 */
function abortDuringResolution(): AbortSignal {
  let armed = false;
  return {
    get aborted() {
      if (armed) return true;
      const stack = new Error().stack ?? '';
      const inResolution =
        stack.includes('isCancelled') &&
        !stack.includes('stopIfCancelled') &&
        !stack.includes('parseSource');
      if (inResolution) armed = true;
      return inResolution;
    },
  } as unknown as AbortSignal;
}

describe('root Package detection', () => {
  it('reports the root Package when a root Dockerfile exists', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('Dockerfile', 'FROM alpine:3.20\n')]);

    expect(result.packages).toEqual([
      { ecosystem: 'docker', manager: 'docker', rootPath: '', manifestPath: 'Dockerfile' },
    ]);
  });

  it('reports one root Package per ecosystem for a polyglot root', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'js-app' })),
      file('Cargo.toml', '[package]\nname = "rs-app"\n'),
      file('pyproject.toml', '[project]\nname = "py-app"\n'),
      file('go.mod', 'module example.com/go-app\n'),
      file('pom.xml', '<project><artifactId>java-app</artifactId></project>'),
      file('Dockerfile', 'FROM alpine:3.20\n'),
    ]);

    expect(
      result.packages.map((pkg) => [pkg.ecosystem, pkg.name ?? null, pkg.manifestPath]),
    ).toEqual([
      ['cargo', 'rs-app', 'Cargo.toml'],
      ['docker', null, 'Dockerfile'],
      ['go', 'example.com/go-app', 'go.mod'],
      ['npm', 'js-app', 'package.json'],
      ['maven', 'java-app', 'pom.xml'],
      ['pip', 'py-app', 'pyproject.toml'],
    ]);
  });

  it('reports one Package per ecosystem for a nested directory with several manifests', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'] })),
      file(
        'pom.xml',
        '<project><artifactId>root-maven</artifactId><modules><module>packages/a</module></modules></project>',
      ),
      file('packages/a/package.json', JSON.stringify({ name: 'a-npm' })),
      file('packages/a/pom.xml', '<project><artifactId>a-maven</artifactId></project>'),
    ]);

    expect(
      result.packages
        .filter((pkg) => pkg.rootPath === 'packages/a')
        .map((pkg) => [pkg.ecosystem, pkg.manifestPath]),
    ).toEqual([
      ['npm', 'packages/a/package.json'],
      ['maven', 'packages/a/pom.xml'],
    ]);
  });

  it('reports no Package when no root manifest exists', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([file('src/a.ts', "import 'x';")]);

    expect(result.packages).toEqual([]);
  });
});

describe('robustness', () => {
  it('turns a tree with syntax errors into source_parse_partial and keeps its imports', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('bad.ts', 'export const = = ;;; ((('),
      file('good.ts', "import './ok';"),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'bad.ts',
      'source_parse_partial',
    ]);
    expect(result.importReferences.some((ref) => ref.fromPath === 'good.ts')).toBe(true);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['bad.ts', 'good.ts']);
  });

  it('keeps imports from valid TSX the grammar only partially reads', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('src/a.tsx', "import { x } from './x';\nconst el = <div>a & b</div>;\n"),
      file('src/x.ts', ''),
    ]);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toContainEqual([
      'src/a.tsx',
      'source_parse_partial',
    ]);
    expect(result.importReferences).toEqual([
      {
        fromPath: 'src/a.tsx',
        specifier: './x',
        line: 1,
        typeOnly: false,
        resolution: { kind: 'file', targetPath: 'src/x.ts' },
      },
    ]);
  });

  it('turns an extractor error into source_parse_failed and continues the run', async () => {
    const engine = await loadTestEngine();
    const originalSlice = String.prototype.slice;
    String.prototype.slice = function (this: string, start?: number, end?: number): string {
      if (String(this) === "'./explode'") throw new Error('injected extractor failure');
      return originalSlice.call(this, start, end);
    } as unknown as typeof String.prototype.slice;

    let result: ParsedSnapshot;
    try {
      result = await engine.parseSnapshot([
        file('bad.ts', "import './explode';\n"),
        file('good.ts', "import './ok';\n"),
        file('ok.ts', ''),
      ]);
    } finally {
      String.prototype.slice = originalSlice;
    }

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ path: 'bad.ts', code: 'source_parse_failed' }),
    );
    expect(result.importReferences.some((ref) => ref.fromPath === 'good.ts')).toBe(true);
  });

  it('sorts diagnostics by path with a null path first, then by code', async () => {
    const engine = await loadTestEngine();
    const files = [
      file('a.ts', 'export const = = ;;; ((('),
      file(
        'z.ts',
        `export const = = ;;;\n${Array.from({ length: 5_001 }, (_, index) => `import './m${index}';`).join('\n')}`,
      ),
    ];
    for (let index = 0; index < 101; index += 1) {
      files.push(
        file(
          `projects/p${String(index).padStart(3, '0')}/pyproject.toml`,
          '[project]\nname = "x"\n',
        ),
      );
    }

    const result = await engine.parseSnapshot(files);

    expect(result.diagnostics.map((diag) => [diag.path, diag.code])).toEqual([
      [null, 'source_roots_capped'],
      ['a.ts', 'source_parse_partial'],
      ['z.ts', 'imports_capped'],
      ['z.ts', 'source_parse_partial'],
    ]);
  });

  it('keeps diagnostics free of file content', async () => {
    const engine = await loadTestEngine();
    const secret = 'SECRET_TOKEN_123';
    const result = await engine.parseSnapshot([file('bad.ts', `const ${secret} = = ;;;`)]);

    expect(JSON.stringify(result.diagnostics)).not.toContain(secret);
  });

  it('round-trips prototype-like names as ordinary names', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot([
      file('__proto__.ts', "import '__proto__';\nimport 'constructor';\n"),
      file('constructor.ts', ''),
    ]);

    expect(result.fileMetrics.map((metric) => metric.path)).toEqual([
      '__proto__.ts',
      'constructor.ts',
    ]);
    expect(result.importReferences.map((ref) => ref.resolution)).toEqual([
      { kind: 'external', packageName: '__proto__' },
      { kind: 'external', packageName: 'constructor' },
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('does not grow memory when the same bad file is parsed many times', async () => {
    const engine = await loadTestEngine();
    const bad = file('bad.ts', 'export const = = ;;; (((');
    for (let index = 0; index < 50; index += 1) {
      await engine.parseSnapshot([bad]);
    }

    const before = process.memoryUsage().heapUsed;
    const beforeRss = process.memoryUsage().rss;
    for (let index = 0; index < 500; index += 1) {
      await engine.parseSnapshot([bad]);
    }
    const { heapUsed, rss } = process.memoryUsage();
    const growth = heapUsed - before;
    const rssGrowth = rss - beforeRss;

    expect(growth).toBeLessThan(64 * 1024 * 1024);
    expect(rssGrowth).toBeLessThan(128 * 1024 * 1024);
  });
});

describe('budgets, deadlines, and abort', () => {
  it('stops at the parsed-bytes budget, keeps line counts, and sets truncated', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(
      [file('a.ts', "import './a';\n"), file('b.ts', "import './b';\n")],
      { parsedBytesBudget: 20 },
    );

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('parse_budget_exhausted');
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['a.ts', 'b.ts']);
    expect(result.importReferences.map((ref) => ref.fromPath)).toEqual(['a.ts']);
  });

  it('keeps partial results when the signal is aborted', async () => {
    const engine = await loadTestEngine();
    const controller = new AbortController();
    controller.abort();

    const result = await engine.parseSnapshot([file('a.ts', "import './a';\n")], {
      signal: controller.signal,
    });

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('aborted');
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['a.ts']);
  });

  it('aborts during the resolution phase and keeps the run result', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(
      [file('a.ts', "import './x1';\nimport './x2';\nimport './x3';\n")],
      { signal: abortDuringResolution() },
    );

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.map((diag) => diag.code)).toContain('aborted');
    expect(result.importReferences).toEqual([]);
    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['a.ts']);
  });

  it('reports one aborted diagnostic per file with pending references when resolution aborts', async () => {
    const engine = await loadTestEngine();
    const result = await engine.parseSnapshot(
      [
        file('a.ts', "import './x1';\nimport './x2';\n"),
        file('b.ts', "import './x2';\n"),
        file('c.ts', "import './x3';\n"),
      ],
      { signal: abortDuringResolution() },
    );

    expect(result.truncated).toBe(true);
    expect(result.importReferences).toEqual([]);
    expect(
      result.diagnostics.map((diag) => [diag.path, diag.code] as const),
    ).toContainEqual(['a.ts', 'aborted']);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code] as const)).toContainEqual([
      'b.ts',
      'aborted',
    ]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code] as const)).toContainEqual([
      'c.ts',
      'aborted',
    ]);
    expect(result.diagnostics.filter((diag) => diag.code === 'aborted').length).toBe(4);
  });

  it('reports one deadline_exceeded diagnostic per file with pending references', async () => {
    const engine = await loadTestEngine();
    const realNow = Date.now;
    let armed = false;
    Date.now = (): number => {
      if (armed) return realNow() + 60_000;
      const stack = new Error().stack ?? '';
      const inResolution =
        stack.includes('isCancelled') &&
        !stack.includes('stopIfCancelled') &&
        !stack.includes('parseSource');
      if (inResolution) {
        armed = true;
        return realNow() + 60_000;
      }
      return realNow();
    };

    let result: ParsedSnapshot;
    try {
      result = await engine.parseSnapshot(
        [
          file('a.ts', "import './x1';\n"),
          file('b.ts', "import './x2';\nimport './x3';\n"),
        ],
        { deadline: realNow() + 30_000 },
      );
    } finally {
      Date.now = realNow;
    }

    expect(result.truncated).toBe(true);
    expect(result.importReferences).toEqual([]);
    expect(result.diagnostics.map((diag) => [diag.path, diag.code] as const)).toEqual([
      ['a.ts', 'deadline_exceeded'],
      ['b.ts', 'deadline_exceeded'],
    ]);
  });

  it('marks the run truncated when the deadline has passed', async () => {
    const engine = await loadTestEngine();

    const result = await engine.parseSnapshot([file('a.ts', "import './a';\n")], {
      deadline: Date.now() - 1,
    });

    expect(result.truncated).toBe(true);
  });
});

describe('determinism', () => {
  it('returns byte-identical output for the same input across runs', async () => {
    const engine = await loadTestEngine();
    const files = [
      file('src/b.ts', "import './a';\nexport * from './c';\n"),
      file('src/a.ts', "import type { X } from './c';\n"),
      file('src/c.ts', 'export const c = 1;\n'),
      file('Dockerfile', 'FROM node:22\n'),
    ];

    const first = JSON.stringify(await engine.parseSnapshot(files));
    const second = JSON.stringify(await engine.parseSnapshot([...files].reverse()));

    expect(second).toBe(first);
  });
});
