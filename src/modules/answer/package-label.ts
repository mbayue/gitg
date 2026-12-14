import type { AnalysisPackage } from '@/api/contracts';

/**
 * The name a package row shows; an unnamed package falls back to its path.
 * Package tables and `package-deps` chips share it, so a chip target always
 * matches a table row label. A leaf module, so both can import it without a
 * dependency cycle.
 */
export function packageLabel(pkg: AnalysisPackage): string {
  if (pkg.name !== undefined && pkg.name !== '') return pkg.name;
  return pkg.rootPath === '' ? pkg.manifestPath : pkg.rootPath;
}
