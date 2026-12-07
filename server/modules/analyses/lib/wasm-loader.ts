import type { GrammarBytes, ParserEngineInput } from '@server/engines/parser';

/** One wasm asset the production loader resolved from installed packages. */
export interface ParserWasmSource {
  readonly specifier: string;
  readonly path: string;
}

interface WasmAsset {
  readonly specifier: string;
  readonly grammar?: keyof GrammarBytes;
}

/**
 * The seven grammars plus the tree-sitter runtime, resolved by package
 * specifier from `node_modules` at runtime. No test fixture path is ever
 * referenced, so production and the worker read exactly the shipped assets.
 */
const ASSETS: readonly WasmAsset[] = [
  { specifier: 'web-tree-sitter/web-tree-sitter.wasm' },
  { specifier: 'tree-sitter-typescript/tree-sitter-typescript.wasm', grammar: 'typescript' },
  { specifier: 'tree-sitter-typescript/tree-sitter-tsx.wasm', grammar: 'tsx' },
  { specifier: 'tree-sitter-javascript/tree-sitter-javascript.wasm', grammar: 'javascript' },
  { specifier: 'tree-sitter-python/tree-sitter-python.wasm', grammar: 'python' },
  { specifier: 'tree-sitter-go/tree-sitter-go.wasm', grammar: 'go' },
  { specifier: 'tree-sitter-rust/tree-sitter-rust.wasm', grammar: 'rust' },
  { specifier: 'tree-sitter-java/tree-sitter-java.wasm', grammar: 'java' },
];

async function readBytes(path: string): Promise<Uint8Array> {
  return new Uint8Array(await Bun.file(path).arrayBuffer());
}

/**
 * Resolve and read the tree-sitter runtime and grammars from installed
 * packages. Used by the compute worker; unit tests can assert every resolved
 * source path lives under `node_modules`.
 */
export async function loadProductionParserInput(): Promise<{
  readonly input: ParserEngineInput;
  readonly sources: readonly ParserWasmSource[];
}> {
  const resolved = ASSETS.map((asset) => ({
    ...asset,
    path: Bun.resolveSync(asset.specifier, import.meta.dir),
  }));
  const contents = await Promise.all(resolved.map((asset) => readBytes(asset.path)));

  const runtimeIndex = resolved.findIndex((asset) => asset.grammar === undefined);
  const runtimeWasm = contents[runtimeIndex];
  if (runtimeWasm === undefined) {
    throw new Error('The tree-sitter runtime wasm asset did not resolve.');
  }

  const grammars: Partial<Record<keyof GrammarBytes, Uint8Array>> = {};
  resolved.forEach((asset, index) => {
    if (asset.grammar === undefined) return;
    const bytes = contents[index];
    if (bytes !== undefined) grammars[asset.grammar] = bytes;
  });

  for (const name of ['typescript', 'tsx', 'javascript', 'python', 'go', 'rust', 'java'] as const) {
    if (grammars[name] === undefined) {
      throw new Error(`The ${name} grammar wasm asset did not resolve.`);
    }
  }

  return {
    input: { runtimeWasm, grammars: grammars as GrammarBytes },
    sources: resolved.map((asset) => ({ specifier: asset.specifier, path: asset.path })),
  };
}
