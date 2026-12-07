import { directorySegments, extensionOf, joinPath, normalizeRepoPath } from './paths';
import { resolveWorkspaceImport, type WorkspaceEntry } from './resolve-workspace';
import type { ProjectConfig } from './tsconfig';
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
  project?: ProjectConfig,
  workspaces?: ReadonlyMap<string, WorkspaceEntry>,
): ImportResolution {
  if (specifier === '' || specifier.startsWith('/')) return { kind: 'unresolved' };
  if (!isRelative(specifier)) return resolveBare(specifier, hasFile, project, workspaces);

  const base = normalizeRepoPath([...directorySegments(fromPath), ...specifier.split('/')]);
  if (base === null) return { kind: 'unresolved' };

  const target = firstExisting(candidatesFor(base), hasFile);
  return target === undefined ? { kind: 'unresolved' } : { kind: 'file', targetPath: target };
}

/**
 * Order: tsconfig `paths` targets, then legacy `baseUrl`, then a workspace
 * Package, then an external package. A `paths` match whose targets are all
 * missing does not own the specifier: TypeScript falls back to module
 * resolution, and so does the engine.
 */
function resolveBare(
  specifier: string,
  hasFile: (path: string) => boolean,
  project: ProjectConfig | undefined,
  workspaces: ReadonlyMap<string, WorkspaceEntry> | undefined,
): ImportResolution {
  const targets = project?.bareTargets(specifier);
  if (targets?.paths !== undefined) {
    const target = firstExistingBase(targets.paths, hasFile);
    if (target !== undefined) return { kind: 'file', targetPath: target };
  }
  if (targets?.baseUrl !== undefined) {
    const target = firstExistingBase([targets.baseUrl], hasFile);
    if (target !== undefined) return { kind: 'file', targetPath: target };
  }

  if (!isPackageSpecifier(specifier)) return { kind: 'unresolved' };

  const packageName = packageNameOf(specifier);
  const workspace = workspaces?.get(packageName);
  if (workspace === undefined) return { kind: 'external', packageName };

  const subpath = specifier === packageName ? '.' : `.${specifier.slice(packageName.length)}`;
  return resolveWorkspaceImport(workspace, subpath, (base) => resolveModuleFile(base, hasFile));
}

function firstExistingBase(
  bases: readonly string[],
  hasFile: (path: string) => boolean,
): string | undefined {
  for (const base of bases) {
    const target = firstExisting(candidatesFor(base), hasFile);
    if (target !== undefined) return target;
  }
  return undefined;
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

/** npm-shaped names only: `name`, `name/sub`, `@scope/name`, `@scope/name/sub`. */
const PACKAGE_PART = /^[A-Za-z0-9._-]+$/;

function isPackageSpecifier(specifier: string): boolean {
  const parts = specifier.split('/');
  if (parts.some((part) => part === '')) return false;
  if (specifier.startsWith('@')) {
    const [scope, name, ...rest] = parts;
    if (scope === undefined || name === undefined) return false;
    return (
      scope.length > 1 &&
      PACKAGE_PART.test(scope.slice(1)) &&
      PACKAGE_PART.test(name) &&
      rest.every((part) => PACKAGE_PART.test(part))
    );
  }
  return parts.every((part) => PACKAGE_PART.test(part));
}

/** Resolves a file-or-directory base path, without the `/index` fallback, to a file. */
export function resolveModuleFile(
  base: string,
  hasFile: (path: string) => boolean,
): string | undefined {
  return firstExisting(candidatesFor(base), hasFile);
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
