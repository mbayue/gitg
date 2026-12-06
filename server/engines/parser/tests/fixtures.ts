import {
  createParserEngine,
  type GrammarBytes,
  type ParseFileInput,
  type ParserEngine,
  type ParserEngineInput,
} from '../index';

const REPO_ROOT = new URL('../../../../', import.meta.url);

function packageUrl(relativePath: string): URL {
  return new URL(`node_modules/${relativePath}`, REPO_ROOT);
}

async function readBytes(url: URL): Promise<Uint8Array> {
  return new Uint8Array(await Bun.file(url).arrayBuffer());
}

export async function loadEngineInput(): Promise<ParserEngineInput> {
  const [runtimeWasm, typescript, tsx, javascript, python, go, rust, java] = await Promise.all([
    readBytes(packageUrl('web-tree-sitter/web-tree-sitter.wasm')),
    readBytes(packageUrl('tree-sitter-typescript/tree-sitter-typescript.wasm')),
    readBytes(packageUrl('tree-sitter-typescript/tree-sitter-tsx.wasm')),
    readBytes(packageUrl('tree-sitter-javascript/tree-sitter-javascript.wasm')),
    readBytes(packageUrl('tree-sitter-python/tree-sitter-python.wasm')),
    readBytes(packageUrl('tree-sitter-go/tree-sitter-go.wasm')),
    readBytes(packageUrl('tree-sitter-rust/tree-sitter-rust.wasm')),
    readBytes(packageUrl('tree-sitter-java/tree-sitter-java.wasm')),
  ]);
  const grammars: GrammarBytes = { typescript, tsx, javascript, python, go, rust, java };
  return { runtimeWasm, grammars };
}

let sharedEngine: Promise<ParserEngine> | undefined;

export function loadTestEngine(): Promise<ParserEngine> {
  sharedEngine ??= loadEngineInput().then(createParserEngine);
  return sharedEngine;
}

export function file(path: string, content: string | null = ''): ParseFileInput {
  return { path, content };
}
