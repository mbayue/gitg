import { JS_QUERY, PYTHON_QUERY, TS_QUERY } from './queries';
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
]);

export interface SourceLanguage {
  readonly grammar: GrammarId;
}

const TS: SourceLanguage = { grammar: 'typescript' };
const TSX: SourceLanguage = { grammar: 'tsx' };
const JS: SourceLanguage = { grammar: 'javascript' };
const PYTHON: SourceLanguage = { grammar: 'python' };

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
]);

export function sourceLanguageFor(extension: string): SourceLanguage | undefined {
  return EXTENSION_LANGUAGES.get(extension);
}
