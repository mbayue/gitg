import { type ReactNode, useMemo } from 'react';
import type { AnalysisDependency, AnalysisPackage } from '@/api/contracts';
import { type AnswerFacts, limitRows, truncationNotice } from './facts';
import { plural } from './garden';
import { packageLabel } from './package-label';
import { EmptyState, formatDependencyKind } from './parts';

/**
 * The package and dependency tables of the `Answer` library.
 *
 * Every row is read from the stored `Analysis` here; the model only names a
 * filter. Rows are tappable and ask a new independent `Question`, so a person
 * can keep exploring without typing.
 */

export interface PackageFilter {
  readonly ecosystem?: string | undefined;
  readonly nameContains?: string | undefined;
}

export interface DependencyFilter {
  readonly name?: string | undefined;
  readonly kind?: string | undefined;
  readonly ecosystem?: string | undefined;
  readonly packageName?: string | undefined;
}

/** The name a package row shows; an unnamed package falls back to its path. */
export { packageLabel };

/**
 * The case rule one ecosystem gives dependency names. npm and PyPI compare
 * case-insensitively (PyPI also folds runs of `.`, `_` and `-`); crates.io
 * folds `_` to `-`; Go and Maven names are case-sensitive. A name filter must
 * follow the ecosystem instead of lowercasing everything.
 */
export function normalizeDependencyName(ecosystem: string, name: string): string {
  const trimmed = name.trim();
  switch (ecosystem.trim().toLowerCase()) {
    case 'pip':
      return trimmed.toLowerCase().replace(/[-_.]+/g, '-');
    case 'npm':
      return trimmed.toLowerCase();
    case 'cargo':
      return trimmed.toLowerCase().replace(/_/g, '-');
    default:
      return trimmed;
  }
}

export function dependencyNameMatches(
  ecosystem: string,
  candidate: string,
  query: string,
): boolean {
  return (
    normalizeDependencyName(ecosystem, candidate) === normalizeDependencyName(ecosystem, query)
  );
}

export function filterPackages(
  packages: readonly AnalysisPackage[] | null,
  filter: PackageFilter,
): AnalysisPackage[] {
  const ecosystem = (filter.ecosystem ?? '').trim().toLowerCase();
  const nameContains = (filter.nameContains ?? '').trim().toLowerCase();
  return (packages ?? []).filter((pkg) => {
    if (ecosystem !== '' && pkg.ecosystem.toLowerCase() !== ecosystem) return false;
    if (nameContains !== '' && !packageLabel(pkg).toLowerCase().includes(nameContains)) {
      return false;
    }
    return true;
  });
}

/** The owning package roots a `packageName` filter selects. */
function owningRoots(
  packages: readonly AnalysisPackage[] | null,
  packageName: string,
): ReadonlySet<string> {
  const roots = new Set<string>();
  for (const pkg of packages ?? []) {
    if (pkg.name === packageName || packageLabel(pkg) === packageName) {
      roots.add(`${pkg.ecosystem}\u0000${pkg.rootPath}`);
    }
  }
  return roots;
}

export function filterDependencies(
  dependencies: readonly AnalysisDependency[] | null,
  filter: DependencyFilter,
  packages: readonly AnalysisPackage[] | null = null,
): AnalysisDependency[] {
  const name = (filter.name ?? '').trim();
  const kind = (filter.kind ?? '').trim().toLowerCase();
  const ecosystem = (filter.ecosystem ?? '').trim().toLowerCase();
  const packageName = (filter.packageName ?? '').trim();
  const roots = packageName === '' ? null : owningRoots(packages, packageName);
  return (dependencies ?? []).filter((dependency) => {
    if (ecosystem !== '' && dependency.ecosystem.toLowerCase() !== ecosystem) return false;
    if (kind !== '' && dependency.kind.toLowerCase() !== kind) return false;
    if (name !== '' && !dependencyNameMatches(dependency.ecosystem, dependency.name, name)) {
      return false;
    }
    if (
      roots !== null &&
      !roots.has(`${dependency.ecosystem}\u0000${dependency.packageRootPath}`)
    ) {
      return false;
    }
    return true;
  });
}

export interface SharedDependency {
  readonly name: string;
  readonly ecosystem: string;
  /** How many distinct packages declare it. */
  readonly packages: number;
}

/** Dependencies ranked by how many distinct packages declare them. */
export function sharedDependencies(
  dependencies: readonly AnalysisDependency[] | null,
): SharedDependency[] {
  const groups = new Map<string, { name: string; ecosystem: string; owners: Set<string> }>();
  for (const dependency of dependencies ?? []) {
    const key = `${dependency.ecosystem}\u0000${normalizeDependencyName(
      dependency.ecosystem,
      dependency.name,
    )}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { name: dependency.name, ecosystem: dependency.ecosystem, owners: new Set() };
      groups.set(key, group);
    }
    group.owners.add(dependency.packageRootPath);
  }
  return [...groups.values()]
    .map((group) => ({
      name: group.name,
      ecosystem: group.ecosystem,
      packages: group.owners.size,
    }))
    .sort(
      (left, right) =>
        right.packages - left.packages ||
        left.name.localeCompare(right.name) ||
        left.ecosystem.localeCompare(right.ecosystem),
    );
}

export function packageNameQuestion(name: string): string {
  return `What does ${name} depend on?`;
}

export function dependencyQuestion(name: string): string {
  return `Which packages depend on ${name}?`;
}

/** The row-count line, for a list that shows every row. */
export function CountNote({
  shown,
  total,
  noun,
  singular,
}: {
  readonly shown: number;
  readonly total: number;
  readonly noun: string;
  readonly singular: string;
}): ReactNode {
  // The button under a longer list says how many there are.
  if (total === 0 || shown < total) return null;
  return (
    <p className="text-[var(--wb-muted)] text-sm tabular-nums">
      {total.toLocaleString()} {total === 1 ? singular : noun}.
    </p>
  );
}

function TruncatedNote({ facts }: { readonly facts: AnswerFacts }): ReactNode {
  const notice = truncationNotice(facts.view);
  if (notice === null) return null;
  return (
    <p className="rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3 py-2 text-[var(--warn)] text-sm">
      {notice}
    </p>
  );
}

export interface PackageTableProps extends PackageFilter {
  readonly limit?: number | undefined;
}

export function PackageTableBody({
  facts,
  ...filter
}: {
  readonly facts: AnswerFacts;
} & PackageTableProps): ReactNode {
  const { ecosystem, nameContains, limit } = filter;
  const rows = useMemo(
    () => filterPackages(facts.view.packages, { ecosystem, nameContains }),
    [facts.view.packages, ecosystem, nameContains],
  );
  const window = limitRows(rows, limit);
  const askPackage = (pkg: AnalysisPackage): void => {
    const label = packageLabel(pkg);
    facts.focusGraph?.({ direction: { kind: 'package', name: label } });
    if (facts.askTableRow !== undefined) {
      facts.askTableRow({ kind: 'package-dependencies', packageName: label });
      return;
    }
    facts.ask(packageNameQuestion(label));
  };

  return (
    <section aria-label="Packages" className="flex flex-col gap-2">
      <TruncatedNote facts={facts} />
      <CountNote
        shown={window.rows.length}
        total={window.total}
        noun="packages"
        singular="package"
      />
      {window.total === 0 ? (
        <EmptyState>No packages match this filter.</EmptyState>
      ) : (
        facts.garden.rows({
          items: rows,
          first: window.rows.length,
          rowOf: (pkg) => ({
            key: `${pkg.ecosystem}\u0000${pkg.rootPath}\u0000${pkg.manifestPath}`,
            name: packageLabel(pkg),
            under: `${pkg.manifestPath} · ${pkg.ecosystem}`,
            onUse: () => askPackage(pkg),
          }),
        })
      )}
    </section>
  );
}

const rowKey = (dependency: AnalysisDependency): string =>
  [
    dependency.ecosystem,
    dependency.packageRootPath,
    dependency.manifestPath,
    dependency.name,
    dependency.kind,
  ].join('\u0000');

export interface DependencyTableProps extends DependencyFilter {
  readonly limit?: number | undefined;
}

export function DependencyTableBody({
  facts,
  ...filter
}: {
  readonly facts: AnswerFacts;
} & DependencyTableProps): ReactNode {
  const { name, kind, ecosystem, packageName, limit } = filter;
  const rows = useMemo(
    () =>
      filterDependencies(
        facts.view.dependencies,
        { name, kind, ecosystem, packageName },
        facts.view.packages,
      ),
    [facts.view.dependencies, facts.view.packages, name, kind, ecosystem, packageName],
  );
  const window = limitRows(rows, limit);
  const filteredByName = (name ?? '').trim() !== '';
  const packageLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const pkg of facts.view.packages ?? []) {
      const key = `${pkg.ecosystem}\u0000${pkg.rootPath}`;
      if (!labels.has(key)) labels.set(key, packageLabel(pkg));
    }
    return labels;
  }, [facts.view.packages]);
  const ownerOf = (dependency: AnalysisDependency): string =>
    packageLabels.get(`${dependency.ecosystem}\u0000${dependency.packageRootPath}`) ??
    (dependency.packageRootPath === '' ? dependency.manifestPath : dependency.packageRootPath);
  // The owner only says something when it differs between rows: a package
  // filter makes it constant, and a name filter makes the package lead, so its
  // rows ask about that package instead of the same dependency again.
  const hasMultipleOwners = useMemo(() => {
    let first: string | undefined;
    for (const row of rows) {
      const owner =
        packageLabels.get(`${row.ecosystem}\u0000${row.packageRootPath}`) ??
        (row.packageRootPath === '' ? row.manifestPath : row.packageRootPath);
      if (first === undefined) first = owner;
      else if (owner !== first) return true;
    }
    return false;
  }, [rows, packageLabels]);
  const showOwner = !filteredByName && (packageName ?? '') === '' && hasMultipleOwners;
  const questionOf = (dependency: AnalysisDependency): string =>
    filteredByName ? packageNameQuestion(ownerOf(dependency)) : dependencyQuestion(dependency.name);
  const askRow = (dependency: AnalysisDependency): void => {
    if (facts.askTableRow === undefined) {
      facts.ask(questionOf(dependency));
      return;
    }
    facts.askTableRow(
      filteredByName
        ? {
            kind: 'package-dependencies',
            packageName: ownerOf(dependency),
          }
        : { kind: 'dependency-dependents', dependencyName: dependency.name },
    );
  };

  return (
    <section aria-label="Dependencies" className="flex flex-col gap-2">
      <TruncatedNote facts={facts} />
      <CountNote
        shown={window.rows.length}
        total={window.total}
        noun="dependencies"
        singular="dependency"
      />
      {window.total === 0 ? (
        <EmptyState>No dependencies match this filter.</EmptyState>
      ) : (
        facts.garden.rows({
          items: rows,
          first: window.rows.length,
          rowOf: (dependency) => {
            const owner = ownerOf(dependency);
            const by = filteredByName ? dependency.manifestPath : showOwner ? owner : '';
            return {
              key: rowKey(dependency),
              name: filteredByName ? owner : dependency.name,
              under: by === '' ? dependency.ecosystem : `${by} · ${dependency.ecosystem}`,
              value: formatDependencyKind(dependency.kind),
              onUse: () => askRow(dependency),
            };
          },
        })
      )}
    </section>
  );
}

export function TopDependenciesBody({
  facts,
  limit,
}: {
  readonly facts: AnswerFacts;
  readonly limit?: number | undefined;
}): ReactNode {
  const rows = useMemo(
    () => sharedDependencies(facts.view.dependencies),
    [facts.view.dependencies],
  );
  const window = limitRows(rows, limit);
  const askDependents = (name: string): void => {
    if (facts.askTableRow === undefined) facts.ask(dependencyQuestion(name));
    else facts.askTableRow({ kind: 'dependency-dependents', dependencyName: name });
  };

  return (
    <section aria-label="Dependencies shared by the most packages" className="flex flex-col gap-2">
      <TruncatedNote facts={facts} />
      <CountNote
        shown={window.rows.length}
        total={window.total}
        noun="shared dependencies"
        singular="shared dependency"
      />
      {window.total === 0 ? (
        <EmptyState>No dependencies were recorded in this analysis.</EmptyState>
      ) : (
        facts.garden.rows({
          items: rows,
          first: window.rows.length,
          rowOf: (row) => ({
            key: `${row.ecosystem}\u0000${normalizeDependencyName(row.ecosystem, row.name)}`,
            name: row.name,
            under: row.ecosystem,
            value: plural(row.packages, 'package'),
            onUse: () => askDependents(row.name),
          }),
        })
      )}
    </section>
  );
}
