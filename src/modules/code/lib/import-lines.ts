/** A file the open file is known to import, from the stored `Graph`. */
export interface ImportTarget {
  readonly id: number;
  readonly path: string;
}

const MAX_LINE_LENGTH = 1000;
const MAX_SCANNED_LINES = 20_000;
const MAX_NAMES_PER_LINE = 32;
const MAX_SUFFIX_PARTS = 16;

/** `import x from './x'`, `} from "./x"`, `require('./x')`, `import('./x')`, `@import './x'`. */
const QUOTED = /(?:\bfrom|\bimport|\brequire|@import|@use)\s*(?:\(\s*)?(['"])([^'"]+)\1/;
/** Python `from .x import y`, and Python or Java `import a.b.c`. */
const DOTTED = /^\s*(?:from\s+([.\w]+)\s+import\s+([\w, ]+)|import\s+(?:static\s+)?([\w.]+))/;
/** Rust `mod x;`. */
const MOD = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/;
const LINE_BREAK = /\r\n|\r|\n/;

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);

/** The path without its extension, and without a name that stands for its folder. */
function stem(path: string): string {
  const bare = path.replace(/(?<=[^/])\.(?:d\.)?\w+$/, '');
  return bare.replace(/\/(?:index|__init__|mod)$/, '');
}

function resolve(from: string, relative: string): string {
  const parts = folderOf(from).split('/').filter(Boolean);
  for (const part of relative.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

/** What one line imports: whole paths, and names that may start with an alias or a package. */
function namedOn(line: string, path: string): { whole: string[]; loose: string[] } {
  const none = { whole: [], loose: [] };
  const quoted = QUOTED.exec(line)?.[2];
  if (quoted !== undefined) {
    return quoted.startsWith('.')
      ? { whole: [resolve(path, quoted)], loose: [] }
      : { whole: [], loose: [quoted] };
  }
  const module = MOD.exec(line)?.[1];
  if (module !== undefined) {
    return { whole: [resolve(path, module), `${stem(path)}/${module}`], loose: [] };
  }
  const dotted = DOTTED.exec(line);
  if (dotted === null) return none;
  const [, from, names = '', plain] = dotted;
  if (plain !== undefined) return { whole: [], loose: [plain.replaceAll('.', '/')] };
  if (from === undefined) return none;
  const dots = /^\.*/.exec(from)?.[0].length ?? 0;
  const base = from.slice(dots).replaceAll('.', '/');
  const inside = names
    .split(',')
    .slice(0, MAX_NAMES_PER_LINE)
    .map((name) => {
      const [first = ''] = name.trim().split(' ');
      return base === '' ? first : `${base}/${first}`;
    });
  if (dots === 0) return { whole: [], loose: [base, ...inside] };
  const up = `./${'../'.repeat(dots - 1)}`;
  return { whole: [base, ...inside].map((name) => resolve(path, up + name)), loose: [] };
}

type IndexEntry = ImportTarget | 'ambiguous';

function recordUnique(map: Map<string, IndexEntry>, key: string, target: ImportTarget): void {
  const existing = map.get(key);
  if (existing === undefined) map.set(key, target);
  else if (existing !== target) map.set(key, 'ambiguous');
}

function uniqueOf(map: ReadonlyMap<string, IndexEntry>, key: string): ImportTarget | undefined {
  const found = map.get(key);
  return found === undefined || found === 'ambiguous' ? undefined : found;
}

/**
 * Which lines of a file import which of its known targets, by line number.
 * It only ever points at files the `Graph` already links to, and leaves a line
 * alone when more than one of them could be meant.
 */
export function importLines(
  text: string,
  path: string,
  targets: readonly ImportTarget[],
): ReadonlyMap<number, ImportTarget> {
  const found = new Map<number, ImportTarget>();
  if (targets.length === 0) return found;

  const byPath = new Map<string, ImportTarget>();
  const byStem = new Map<string, IndexEntry>();
  const bySuffix = new Map<string, IndexEntry>();
  for (const target of targets) {
    byPath.set(target.path, target);
    const targetStem = stem(target.path);
    recordUnique(byStem, targetStem, target);
    const parts = targetStem.split('/').filter(Boolean);
    const start = Math.max(0, parts.length - MAX_SUFFIX_PARTS);
    for (let index = start; index < parts.length; index += 1) {
      recordUnique(bySuffix, parts.slice(index).join('/'), target);
    }
  }

  let number = 0;
  for (const line of text.split(LINE_BREAK)) {
    number += 1;
    if (number > MAX_SCANNED_LINES) break;
    if (line.length > MAX_LINE_LENGTH || !/import|from|require|@use|\bmod\b/.test(line)) continue;
    const { whole, loose } = namedOn(line, path);
    let target: ImportTarget | undefined;
    for (const name of whole) {
      const plain = stem(name);
      target ??= byPath.get(name) ?? uniqueOf(byStem, name) ?? uniqueOf(byStem, plain);
    }
    for (const name of loose) {
      // An alias or a package name comes first, so drop parts from the front.
      const parts = stem(name).split('/').filter(Boolean).slice(-MAX_SUFFIX_PARTS);
      for (let skip = 0; target === undefined && skip < parts.length; skip += 1) {
        target = uniqueOf(bySuffix, parts.slice(skip).join('/'));
      }
    }
    if (target !== undefined) found.set(number, target);
  }
  return found;
}
