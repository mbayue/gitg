/** A file the open file is known to import, from the stored `Graph`. */
export interface ImportTarget {
  readonly id: number;
  readonly path: string;
}

/** One import, and where the line names it. */
export interface ImportLine<Target extends ImportTarget = ImportTarget> {
  readonly target: Target;
  /** Characters from the start of the line. */
  readonly from: number;
  readonly to: number;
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

interface Named {
  /** Where in the line the file is named. */
  readonly from: number;
  readonly to: number;
  readonly whole: readonly string[];
  /** Names that may start with an alias or a package. */
  readonly loose: readonly string[];
}

function namedOn(line: string, path: string): Named | null {
  /** The first place these words stand after a keyword. */
  const after = (keyword: string, words: string): Pick<Named, 'from' | 'to'> => {
    const from = line.indexOf(words, line.indexOf(keyword) + keyword.length);
    return { from, to: from + words.length };
  };
  const match = QUOTED.exec(line);
  const quoted = match?.[2];
  if (match !== null && quoted !== undefined) {
    // The match ends with the closing quote.
    const to = match.index + match[0].length - 1;
    const place = { from: to - quoted.length, to };
    return quoted.startsWith('.')
      ? { ...place, whole: [resolve(path, quoted)], loose: [] }
      : { ...place, whole: [], loose: [quoted] };
  }
  const module = MOD.exec(line)?.[1];
  if (module !== undefined) {
    return {
      ...after('mod', module),
      whole: [resolve(path, module), `${stem(path)}/${module}`],
      loose: [],
    };
  }
  const dotted = DOTTED.exec(line);
  if (dotted === null) return null;
  const [, from, names = '', plain] = dotted;
  if (plain !== undefined) {
    return { ...after('import', plain), whole: [], loose: [plain.replaceAll('.', '/')] };
  }
  if (from === undefined) return null;
  const dots = /^\.*/.exec(from)?.[0].length ?? 0;
  const base = from.slice(dots).replaceAll('.', '/');
  const inside = names
    .split(',')
    .slice(0, MAX_NAMES_PER_LINE)
    .map((name) => {
      const [first = ''] = name.trim().split(' ');
      return base === '' ? first : `${base}/${first}`;
    });
  // `from . import views` names the file after `import`.
  const place = base === '' ? after('import', names.trim()) : after('from', from);
  if (dots === 0) return { ...place, whole: [], loose: [base, ...inside] };
  const up = `./${'../'.repeat(dots - 1)}`;
  return { ...place, whole: [base, ...inside].map((name) => resolve(path, up + name)), loose: [] };
}

type IndexEntry<Target> = Target | 'ambiguous';

function recordUnique<Target>(
  map: Map<string, IndexEntry<Target>>,
  key: string,
  target: Target,
): void {
  const existing = map.get(key);
  if (existing === undefined) map.set(key, target);
  else if (existing !== target) map.set(key, 'ambiguous');
}

function uniqueOf<Target>(
  map: ReadonlyMap<string, IndexEntry<Target>>,
  key: string,
): Target | undefined {
  const found = map.get(key);
  return found === 'ambiguous' ? undefined : found;
}

/**
 * Which lines of a file import which of its known targets, by line number.
 * It only ever points at files the `Graph` already links to, and leaves a line
 * alone when more than one of them could be meant.
 */
export function importLines<Target extends ImportTarget>(
  text: string,
  path: string,
  targets: readonly Target[],
): ReadonlyMap<number, ImportLine<Target>> {
  const found = new Map<number, ImportLine<Target>>();
  if (targets.length === 0) return found;

  const byPath = new Map<string, Target>();
  const byStem = new Map<string, IndexEntry<Target>>();
  const bySuffix = new Map<string, IndexEntry<Target>>();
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
    const named = namedOn(line, path);
    if (named === null) continue;
    const { from, to, whole, loose } = named;
    let target: Target | undefined;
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
    if (target !== undefined) found.set(number, { target, from, to });
  }
  return found;
}
