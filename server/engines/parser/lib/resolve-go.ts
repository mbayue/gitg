import { normalizeRepoPath } from './paths';
import type { GoModuleInfo } from './run';
import type { ImportResolution } from './types';

/**
 * An import path under a module path names a package directory in that module;
 * anything else (standard library, third-party modules) is external.
 */
export function resolveGoImport(
  specifier: string,
  modules: readonly GoModuleInfo[],
): ImportResolution {
  const owner = longestModuleOwner(specifier, modules);
  if (owner === undefined) return { kind: 'external', packageName: specifier };

  const relative =
    specifier === owner.modulePath ? '' : specifier.slice(owner.modulePath.length + 1);
  const targetPath = normalizeRepoPath([owner.directory, ...relative.split('/')]);
  if (targetPath === null) return { kind: 'unresolved' };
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
