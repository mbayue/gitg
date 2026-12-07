import { normalizeRepoPath } from './paths';
import type { GoModuleInfo } from './run';
import type { ImportResolution } from './types';

/**
 * An import path under a module path names a package directory in that module,
 * but only when the snapshot really holds Go files there; anything else
 * (standard library, third-party modules, missing directories) is not an Import.
 * Segments after the module path that are `.`, `..`, or empty would escape or
 * move within the module tree, so they are never resolved.
 */
export function resolveGoImport(
  specifier: string,
  modules: readonly GoModuleInfo[],
  packageDirectories: ReadonlySet<string>,
): ImportResolution {
  const owner = longestModuleOwner(specifier, modules);
  if (owner === undefined) return { kind: 'external', packageName: specifier };

  const relative =
    specifier === owner.modulePath ? '' : specifier.slice(owner.modulePath.length + 1);
  const segments = relative === '' ? [] : relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { kind: 'unresolved' };
  }
  const targetPath = normalizeRepoPath([owner.directory, ...segments]);
  if (targetPath === null || !packageDirectories.has(targetPath)) {
    return { kind: 'unresolved' };
  }
  return { kind: 'directory', targetPath };
}

function longestModuleOwner(
  specifier: string,
  modules: readonly GoModuleInfo[],
): GoModuleInfo | undefined {
  let owner: GoModuleInfo | undefined;
  for (const module of modules) {
    if (specifier !== module.modulePath && !specifier.startsWith(`${module.modulePath}/`)) {
      continue;
    }
    if (owner === undefined || module.modulePath.length > owner.modulePath.length) {
      owner = module;
    }
  }
  return owner;
}
