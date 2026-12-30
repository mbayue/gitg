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
const DOTTED =
  /^\s*(?:from\s+([.\w]+)\s+import\s+([\w*][\w*, \t]*)|import\s+(?:static\s+)?([\w.]+))/d;
/** Rust `mod x;`. */
const MOD = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/d;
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
  readonly name: string;
  /** Relative names resolve against the current file; others may have an alias. */
  readonly relative: boolean;
}

function namesOn(line: string, path: string): readonly Named[] {
  const match = QUOTED.exec(line);
  const quoted = match?.[2];
  if (match !== null && quoted !== undefined) {
    // The match ends with the closing quote.
    const to = match.index + match[0].length - 1;
    const relative = quoted.startsWith('.');
    return [
      { from: to - quoted.length, to, name: relative ? resolve(path, quoted) : quoted, relative },
    ];
  }
  const rust = MOD.exec(line);
  const module = rust?.[1];
  const moduleRange = rust?.indices?.[1];
  if (module !== undefined && moduleRange !== undefined) {
    const [from, to] = moduleRange;
    return [resolve(path, module), `${stem(path)}/${module}`].map((name) => ({
      from,
      to,
      name,
      relative: true,
    }));
  }
  const dotted = DOTTED.exec(line);
  if (dotted === null) return [];
  const [, moduleName, names = '', plain] = dotted;
  const plainRange = dotted.indices?.[3];
  if (plain !== undefined && plainRange !== undefined) {
    const [from, to] = plainRange;
    return [{ from, to, name: plain.replaceAll('.', '/'), relative: false }];
  }
  const moduleNameRange = dotted.indices?.[1];
  const namesRange = dotted.indices?.[2];
  if (moduleName === undefined || moduleNameRange === undefined || namesRange === undefined)
    return [];
  const dots = /^\.*/.exec(moduleName)?.[0].length ?? 0;
  const base = moduleName.slice(dots).replaceAll('.', '/');
  const relative = dots > 0;
  const up = relative ? `./${'../'.repeat(dots - 1)}` : '';
  const candidate = (name: string, [from, to]: [number, number]): Named => ({
    from,
    to,
    name: relative ? resolve(path, up + name) : name,
    relative,
  });
  const found = base === '' ? [] : [candidate(base, moduleNameRange)];
  for (const match of names.matchAll(/(?:^|,)\s*(\w+|\*)/dg)) {
    if (found.length >= MAX_NAMES_PER_LINE) break;
    const word = match[1];
    const range = match.indices?.[1];
    if (word === undefined || range === undefined || (word === '*' && base !== '')) continue;
    const name = base === '' ? (word === '*' ? '' : word) : `${base}/${word}`;
    const offset = namesRange[0];
    found.push(candidate(name, [offset + range[0], offset + range[1]]));
  }
  // An imported name may be exported by this package's initializer.
  if (base === '' && found.length > 0 && !names.startsWith('*')) {
    found.push(candidate('', moduleNameRange));
  }
  return found;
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
    for (const { from, to, name, relative } of namesOn(line, path)) {
      if (from >= to) continue;
      const plain = stem(name);
      let target: Target | undefined;
      if (relative) {
        target = byPath.get(name) ?? uniqueOf(byStem, name) ?? uniqueOf(byStem, plain);
      } else {
        // An alias or a package name comes first, so drop parts from the front.
        const parts = plain.split('/').filter(Boolean).slice(-MAX_SUFFIX_PARTS);
        for (let skip = 0; target === undefined && skip < parts.length; skip += 1) {
          target = uniqueOf(bySuffix, parts.slice(skip).join('/'));
        }
      }
      if (target === undefined) continue;
      found.set(number, { target, from, to });
      break;
    }
  }
  return found;
}
