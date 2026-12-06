import { directorySegments, extensionOf, normalizeRepoPath } from './paths';
import type { ImportResolution } from './types';

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

const TS_SOURCES_FOR_JS_EXTENSION: ReadonlyMap<string, readonly string[]> = new Map([
  ['.js', ['.ts', '.tsx', '.d.ts']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts', '.d.mts']],
  ['.cjs', ['.cts', '.d.cts']],
]);

export function resolveJsImport(
  fromPath: string,
  specifier: string,
  hasFile: (path: string) => boolean,
): ImportResolution {
  if (specifier === '' || specifier.startsWith('/')) return { kind: 'unresolved' };
  if (!isRelative(specifier)) return { kind: 'external', packageName: packageNameOf(specifier) };

  const base = normalizeRepoPath([...directorySegments(fromPath), ...specifier.split('/')]);
  if (base === null) return { kind: 'unresolved' };

  const target = firstExisting(candidatesFor(base), hasFile);
  return target === undefined ? { kind: 'unresolved' } : { kind: 'file', targetPath: target };
}

function isRelative(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? '');
}

function candidatesFor(base: string): string[] {
  const extension = extensionOf(base);
  const mapped = TS_SOURCES_FOR_JS_EXTENSION.get(extension);
  if (mapped !== undefined) {
    const stem = base.slice(0, -extension.length);
    return [...mapped.map((source) => `${stem}${source}`), base];
  }

  const candidates = [base];
  if (base === '') return candidates;
  for (const extensionCandidate of SOURCE_EXTENSIONS) {
    candidates.push(`${base}${extensionCandidate}`);
  }
  for (const extensionCandidate of SOURCE_EXTENSIONS) {
    candidates.push(joinPath(base, `index${extensionCandidate}`));
  }
  return candidates;
}

function firstExisting(
  candidates: readonly string[],
  hasFile: (path: string) => boolean,
): string | undefined {
  return candidates.find((candidate) => candidate !== '' && hasFile(candidate));
}

function joinPath(directory: string, name: string): string {
  return directory === '' ? name : `${directory}/${name}`;
}
