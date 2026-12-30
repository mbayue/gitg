/** A file the open file is known to import, from the stored `Graph`. */
export interface ImportTarget {
  readonly id: number;
  readonly path: string;
}

const MAX_LINE_LENGTH = 1000;

/** `import x from './x'`, `} from "./x"`, `require('./x')`, `import('./x')`, `@import './x'`. */
const QUOTED = /(?:\bfrom|\bimport|\brequire|@import|@use)\s*\(?\s*(['"])([^'"]+)\1/;
/** Python `from .x import y`, and Python or Java `import a.b.c`. */
const DOTTED = /^\s*(?:from\s+([.\w]+)\s+import\s+([\w, ]+)|import\s+(?:static\s+)?([\w.]+))/;
/** Rust `mod x;`. */
const MOD = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/;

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
  const inside = names.split(',').map((name) => {
    const [first = ''] = name.trim().split(' ');
    return base === '' ? first : `${base}/${first}`;
  });
  if (dots === 0) return { whole: [], loose: [base, ...inside] };
  const up = `./${'../'.repeat(dots - 1)}`;
  return { whole: [base, ...inside].map((name) => resolve(path, up + name)), loose: [] };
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
  const stems = targets.map((target) => ({ target, stem: stem(target.path) }));
  const only = (matches: (candidate: string) => boolean): ImportTarget | undefined => {
    const [first, ...others] = stems.filter((candidate) => matches(candidate.stem));
    return others.length === 0 ? first?.target : undefined;
  };

  let number = 0;
  for (const line of text.split('\n')) {
    number += 1;
    if (line.length > MAX_LINE_LENGTH || !/import|from|require|@use|\bmod\b/.test(line)) continue;
    const { whole, loose } = namedOn(line, path);
    let target: ImportTarget | undefined;
    for (const name of whole) {
      const plain = stem(name);
      target ??=
        targets.find((candidate) => candidate.path === name) ??
        only((candidate) => candidate === name || candidate === plain);
    }
    for (const name of loose) {
      // An alias or a package name comes first, so drop parts from the front.
      const parts = stem(name).split('/').filter(Boolean);
      for (let skip = 0; target === undefined && skip < parts.length; skip += 1) {
        const end = parts.slice(skip).join('/');
        target = only((candidate) => candidate === end || candidate.endsWith(`/${end}`));
      }
    }
    if (target !== undefined) found.set(number, target);
  }
  return found;
}
