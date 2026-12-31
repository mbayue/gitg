import { type ReactNode, useMemo } from 'react';
import type { AnalysisDependency, AnalysisPackage } from '@/api/contracts';
import { type AnswerFacts, limitRows, truncationNotice, useAnswerFacts } from './facts';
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

/** The package that declares one dependency, for the table's owner column. */
export function owningPackageLabel(
  dependency: AnalysisDependency,
  packages: readonly AnalysisPackage[] | null,
): string {
  for (const pkg of packages ?? []) {
    if (pkg.rootPath === dependency.packageRootPath && pkg.ecosystem === dependency.ecosystem) {
      return packageLabel(pkg);
    }
  }
  return dependency.packageRootPath === '' ? dependency.manifestPath : dependency.packageRootPath;
}

export function packageNameQuestion(name: string): string {
  return `What does ${name} depend on?`;
}

export function packageQuestion(pkg: AnalysisPackage): string {
  return packageNameQuestion(packageLabel(pkg));
}

export function dependencyQuestion(name: string): string {
  return `Which packages depend on ${name}?`;
}

/** The row-count line: a table never hides rows silently. */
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
  const garden = useAnswerFacts()?.garden;
  // In the garden the button under a list says how many more there are.
  if (total === 0 || (garden !== undefined && shown < total)) return null;
  const label = total === 1 ? singular : noun;
  if (shown < total) {
    return (
      <p className="text-[var(--wb-muted)] text-sm tabular-nums">
        Showing {shown.toLocaleString()} of {total.toLocaleString()} {label}.
      </p>
    );
  }
  return (
    <p className="text-[var(--wb-muted)] text-sm tabular-nums">
      {total.toLocaleString()} {label}.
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

/**
 * A row that asks a new question. The whole row is the target (tap anywhere)
 * and focusable, so Enter or Space on a keyboard does the same thing.
 */
function AskRow({
  question,
  onAsk,
  children,
}: {
  readonly question: string;
  readonly onAsk: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <tr
      tabIndex={0}
      aria-label={`Ask: ${question}`}
      onClick={onAsk}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onAsk();
        }
      }}
      className="cursor-pointer border-[var(--wb-line)] border-b align-top transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-accent-soft)] focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:-outline-offset-2"
    >
      {children}
    </tr>
  );
}

export function HeadCell({
  children,
  hiddenInNarrow = false,
  alignRight = false,
}: {
  readonly children: ReactNode;
  readonly hiddenInNarrow?: boolean;
  readonly alignRight?: boolean;
}): ReactNode {
  return (
    <th
      scope="col"
      className={`whitespace-nowrap border-[var(--wb-line)] border-b py-2 pr-3 font-medium first:pl-0 last:pr-0 ${
        hiddenInNarrow ? 'hidden @md:table-cell' : ''
      } ${alignRight ? 'text-right' : ''}`}
    >
      {children}
    </th>
  );
}

export function Cell({
  children,
  hiddenInNarrow = false,
  alignRight = false,
  strong = false,
}: {
  readonly children: ReactNode;
  readonly hiddenInNarrow?: boolean;
  readonly alignRight?: boolean;
  readonly strong?: boolean;
}): ReactNode {
  return (
    <td
      className={`border-[var(--wb-line)] border-b py-2 pr-3 text-sm first:pl-0 last:pr-0 break-words [hyphens:none] ${
        hiddenInNarrow ? 'hidden @md:table-cell' : ''
      } ${alignRight ? 'text-right tabular-nums' : ''} ${strong ? 'font-semibold' : ''}`}
    >
      {children}
    </td>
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
      ) : facts.garden !== undefined ? (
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
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>Name</HeadCell>
                <HeadCell>Ecosystem</HeadCell>
                <HeadCell hiddenInNarrow>Manifest</HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((pkg) => {
                const label = packageLabel(pkg);
                const question = packageNameQuestion(label);
                return (
                  <AskRow
                    key={`${pkg.ecosystem}\u0000${pkg.rootPath}\u0000${pkg.manifestPath}`}
                    question={question}
                    onAsk={() => askPackage(pkg)}
                  >
                    <Cell strong>
                      <span translate="no">{label}</span>
                      <span
                        translate="no"
                        className="mt-0.5 block font-normal text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere] @md:hidden"
                      >
                        {pkg.manifestPath}
                      </span>
                    </Cell>
                    <Cell>{pkg.ecosystem}</Cell>
                    <Cell hiddenInNarrow>
                      <span translate="no" className="[overflow-wrap:anywhere]">
                        {pkg.manifestPath}
                      </span>
                    </Cell>
                  </AskRow>
                );
              })}
            </tbody>
          </table>
        </div>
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
  // The card is one column wide on a phone and a third of a desktop, so four
  // data columns would break words mid-word. The narrow layout merges Kind,
  // Ecosystem and (when it varies) the owning Package under the name; a wide
  // card shows them as columns. A Package filter makes that column constant,
  // so it is dropped rather than repeated on every row. Similarly, filtering by
  // dependency name makes Dependency constant, so the owning Package leads and
  // row taps inspect that package instead of looping on the same dependency.
  // In the garden the list can grow past the window, so every row counts there.
  const listed = facts.garden === undefined ? window.rows : rows;
  const hasMultipleOwners = useMemo(() => {
    let first: string | undefined;
    for (const row of listed) {
      const owner =
        packageLabels.get(`${row.ecosystem}\u0000${row.packageRootPath}`) ??
        (row.packageRootPath === '' ? row.manifestPath : row.packageRootPath);
      if (first === undefined) first = owner;
      else if (owner !== first) return true;
    }
    return false;
  }, [listed, packageLabels]);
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
      ) : facts.garden !== undefined ? (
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
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>{filteredByName ? 'Package' : 'Dependency'}</HeadCell>
                <HeadCell hiddenInNarrow>Kind</HeadCell>
                <HeadCell hiddenInNarrow>Ecosystem</HeadCell>
                {showOwner ? <HeadCell hiddenInNarrow>Package</HeadCell> : null}
                <HeadCell hiddenInNarrow>Manifest</HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((dependency) => {
                const owner = owningPackageLabel(dependency, facts.view.packages);
                const question = questionOf(dependency);
                return (
                  <AskRow
                    key={rowKey(dependency)}
                    question={question}
                    onAsk={() => askRow(dependency)}
                  >
                    <Cell strong>
                      <span translate="no">{filteredByName ? owner : dependency.name}</span>
                      <span
                        translate="no"
                        className="mt-0.5 block font-normal text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere] @md:hidden"
                      >
                        {formatDependencyKind(dependency.kind)} · {dependency.ecosystem}
                        {filteredByName
                          ? dependency.manifestPath !== owner
                            ? ` · ${dependency.manifestPath}`
                            : null
                          : showOwner
                            ? ` · ${owner}`
                            : null}
                      </span>
                    </Cell>
                    <Cell hiddenInNarrow>{formatDependencyKind(dependency.kind)}</Cell>
                    <Cell hiddenInNarrow>{dependency.ecosystem}</Cell>
                    {showOwner ? (
                      <Cell hiddenInNarrow>
                        <span translate="no">{owner}</span>
                      </Cell>
                    ) : null}
                    <Cell hiddenInNarrow>
                      <span translate="no" className="[overflow-wrap:anywhere]">
                        {dependency.manifestPath}
                      </span>
                    </Cell>
                  </AskRow>
                );
              })}
            </tbody>
          </table>
        </div>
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
      ) : facts.garden !== undefined ? (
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
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>Dependency</HeadCell>
                <HeadCell>Ecosystem</HeadCell>
                <HeadCell alignRight>Packages</HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((row) => {
                const question = dependencyQuestion(row.name);
                return (
                  <AskRow
                    key={`${row.ecosystem}\u0000${normalizeDependencyName(row.ecosystem, row.name)}`}
                    question={question}
                    onAsk={() => askDependents(row.name)}
                  >
                    <Cell strong>
                      <span translate="no">{row.name}</span>
                    </Cell>
                    <Cell>{row.ecosystem}</Cell>
                    <Cell alignRight>{row.packages.toLocaleString()}</Cell>
                  </AskRow>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
