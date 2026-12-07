import type { Package } from '../../parser/index';
import { basename } from './paths';
import type { GraphPackageDescriptor } from './types';

export interface ResolvedPackages {
  /** Packages whose directory survives the node cap, keyed by directory, each list sorted. */
  readonly byDirectory: Map<string, readonly Package[]>;
  /** Packages declared at the repository root, sorted. */
  readonly root: readonly Package[];
}

/** Positive when `a` sorts before `b`: ecosystems, then manifests, then names. */
export function comparePackages(a: Package, b: Package): number {
  return (
    compare(a.ecosystem, b.ecosystem) ||
    compare(a.manifestPath, b.manifestPath) ||
    compare(a.name ?? '', b.name ?? '') ||
    compare(a.manager, b.manager)
  );
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function describePackage(pkg: Package): GraphPackageDescriptor {
  return {
    ecosystem: pkg.ecosystem,
    manager: pkg.manager,
    ...(pkg.name === undefined ? {} : { name: pkg.name }),
    manifestPath: pkg.manifestPath,
  };
}

export function describePackages(packages: readonly Package[]): GraphPackageDescriptor[] {
  return [...packages].sort(comparePackages).map(describePackage);
}

/** The node label for a directory: its Package name when unambiguous, else the directory name. */
export function packageLabel(directory: string, packages: readonly Package[]): string {
  const single = packages.length === 1 ? packages[0] : undefined;
  if (single?.name !== undefined && single.name.length > 0) return single.name;
  return basename(directory);
}

/**
 * Splits the parsed `Package`s into root Packages (attributes of the `repo`
 * node) and directory Packages. A directory Package survives only when its
 * directory still holds a kept file, so a node-cap drop removes it with the
 * folder it replaced.
 */
export function resolvePackages(
  packages: readonly Package[],
  keptDirectories: ReadonlySet<string>,
): ResolvedPackages {
  const root: Package[] = [];
  const grouped = new Map<string, Package[]>();

  for (const pkg of packages) {
    if (pkg.rootPath === '') {
      root.push(pkg);
      continue;
    }
    if (!keptDirectories.has(pkg.rootPath)) continue;
    const list = grouped.get(pkg.rootPath);
    if (list === undefined) grouped.set(pkg.rootPath, [pkg]);
    else list.push(pkg);
  }

  const byDirectory = new Map<string, readonly Package[]>();
  for (const directory of [...grouped.keys()].sort(compare)) {
    const list = grouped.get(directory);
    if (list !== undefined) byDirectory.set(directory, list.sort(comparePackages));
  }
  root.sort(comparePackages);

  return { byDirectory, root };
}
