import { describe, expect, it } from 'bun:test';
import { createParserEngine } from '../index';
import { file, loadEngineInput, loadTestEngine } from './fixtures';

describe('createParserEngine', () => {
  it('loads the runtime and all seven grammars from injected bytes', async () => {
    const engine = await loadTestEngine();

    expect(typeof engine.parseSnapshot).toBe('function');
    const result = await engine.parseSnapshot([]);
    expect(result.importReferences).toEqual([]);
  });

  it('rejects when a grammar is not valid grammar bytes', async () => {
    const input = await loadEngineInput();

    await expect(
      createParserEngine({
        runtimeWasm: input.runtimeWasm,
        grammars: { ...input.grammars, go: new Uint8Array([0, 1, 2, 3]) },
      }),
    ).rejects.toThrow();
  });

  it('accepts the same runtime bytes in a new array', async () => {
    const input = await loadEngineInput();
    await loadTestEngine();

    const engine = await createParserEngine({
      ...input,
      runtimeWasm: input.runtimeWasm.slice(),
    });

    expect(typeof engine.parseSnapshot).toBe('function');
  });

  it('rejects a later engine whose runtime bytes differ from the first', async () => {
    const input = await loadEngineInput();
    await loadTestEngine();

    const changed = input.runtimeWasm.slice();
    changed[0] = (changed[0] ?? 0) ^ 0xff;

    await expect(
      createParserEngine({ ...input, runtimeWasm: changed }),
    ).rejects.toThrow(/runtime/i);
  });
});

describe('parseSnapshot', () => {
  it('returns an empty but valid fact sheet for an empty repository', async () => {
    const engine = await loadTestEngine();

    expect(await engine.parseSnapshot([])).toEqual({
      importReferences: [],
      packages: [],
      dependencies: [],
      fileMetrics: [],
      diagnostics: [],
      truncated: false,
    });
  });

  it('throws on invalid options, which are caller bugs', async () => {
    const engine = await loadTestEngine();

    await expect(engine.parseSnapshot([], { parsedBytesBudget: -1 })).rejects.toThrow(TypeError);
    await expect(engine.parseSnapshot([], { deadline: Number.NaN })).rejects.toThrow(TypeError);
  });

  it('skips files with null content without error or metrics', async () => {
    const engine = await loadTestEngine();

    const result = await engine.parseSnapshot([file('image.png', null)]);

    expect(result.fileMetrics).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not throw for repository content that the grammar cannot parse', async () => {
    const engine = await loadTestEngine();

    const result = await engine.parseSnapshot([
      file('broken.ts', 'import {'.repeat(2000)),
      file('ok.ts', "import './x';"),
    ]);

    expect(result.fileMetrics.map((metric) => metric.path)).toEqual(['broken.ts', 'ok.ts']);
    expect(result.importReferences.some((ref) => ref.fromPath === 'ok.ts')).toBe(true);
  });
});
