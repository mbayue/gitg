import type { Query, Tree } from 'web-tree-sitter';
import { extractGoImports } from './extract-go';
import { extractJava } from './extract-java';
import { extractJsLike, type RawImport } from './extract-js';
import { extractPython } from './extract-python';
import { extractRustImports } from './extract-rust';
import { GO_QUERY, JAVA_QUERY, JS_QUERY, PYTHON_QUERY, RUST_QUERY, TS_QUERY } from './queries';
import type { GrammarBytes } from './types';

export type GrammarId = keyof GrammarBytes;

export const GRAMMAR_IDS: readonly GrammarId[] = [
  'typescript',
  'tsx',
  'javascript',
  'python',
  'go',
  'rust',
  'java',
];

/**
 * Import-extraction queries per grammar. Languages without a query here still
 * get line counts; their extraction is added by later language tickets.
 */
export const GRAMMAR_QUERIES: ReadonlyMap<GrammarId, string> = new Map<GrammarId, string>([
  ['typescript', TS_QUERY],
  ['tsx', TS_QUERY],
  ['javascript', JS_QUERY],
  ['python', PYTHON_QUERY],
  ['go', GO_QUERY],
  ['rust', RUST_QUERY],
  ['java', JAVA_QUERY],
]);

export interface SourceExtraction {
  readonly imports: readonly RawImport[];
  readonly exportCount: number;
  /** Java: the file's package declaration, used to find its implied source root. */
  readonly packageName?: string;
}

export type SourceExtractor = (tree: Tree, query: Query) => SourceExtraction;

/** Turns a grammar's query matches into imports; languages without one keep line counts only. */
export const SOURCE_EXTRACTORS: ReadonlyMap<GrammarId, SourceExtractor> = new Map<
  GrammarId,
  SourceExtractor
>([
  ['typescript', extractJsLike],
  ['tsx', extractJsLike],
  ['javascript', extractJsLike],
  ['python', extractPython],
  ['go', extractGoImports],
  ['rust', extractRustImports],
  ['java', extractJava],
]);

export interface SourceLanguage {
  readonly grammar: GrammarId;
}

const TS: SourceLanguage = { grammar: 'typescript' };
const TSX: SourceLanguage = { grammar: 'tsx' };
const JS: SourceLanguage = { grammar: 'javascript' };
const PYTHON: SourceLanguage = { grammar: 'python' };
const GO: SourceLanguage = { grammar: 'go' };
const RUST: SourceLanguage = { grammar: 'rust' };
const JAVA: SourceLanguage = { grammar: 'java' };

const EXTENSION_LANGUAGES: ReadonlyMap<string, SourceLanguage> = new Map([
  ['.ts', TS],
  ['.mts', TS],
  ['.cts', TS],
  ['.tsx', TSX],
  ['.js', JS],
  ['.jsx', JS],
  ['.mjs', JS],
  ['.cjs', JS],
  ['.py', PYTHON],
  ['.go', GO],
  ['.rs', RUST],
  ['.java', JAVA],
]);

export function sourceLanguageFor(extension: string): SourceLanguage | undefined {
  return EXTENSION_LANGUAGES.get(extension);
}
