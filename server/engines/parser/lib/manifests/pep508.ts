import { z } from 'zod';
import type { ParseRun } from '../run';
import type { DependencyKind, DependencyReference } from '../types';

/** A PEP 508 requirement: a name plus an optional version specifier or URL. */
export interface Requirement {
  readonly name: string;
  readonly versionSpec?: string;
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?/;
const STRING_LIST = z.array(z.string());
/** One PEP 440 clause: a comparison operator and a bounded version token. */
const SPECIFIER_CLAUSE = /^(?:===|==|~=|!=|<=|>=|<|>)\s*[0-9A-Za-z][0-9A-Za-z.*+!_-]*$/;

export function readStringList(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  const parsed = STRING_LIST.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function parseRequirement(text: string): Requirement | undefined {
  const nameMatch = NAME.exec(text);
  if (nameMatch === null) return undefined;

  const name = nameMatch[0];
  let rest = text.slice(name.length).trimStart();

  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close < 0) return undefined;
    rest = rest.slice(close + 1).trimStart();
  }

  const versionSpec = versionSpecifier(rest);
  if (versionSpec === undefined && rest !== '' && !rest.startsWith(';')) {
    return undefined;
  }

  return versionSpec === undefined ? { name } : { name, versionSpec };
}

function versionSpecifier(rest: string): string | undefined {
  if (rest === '' || rest.startsWith(';')) return undefined;

  if (rest.startsWith('@')) {
    // Markers follow a URL only after whitespace + `;`, so a `;` inside the URL survives.
    const url = rest.slice(1).split(/\s;/, 1)[0]?.trim() ?? '';
    return url === '' ? undefined : url;
  }

  if (rest.startsWith('(')) {
    const close = rest.indexOf(')');
    if (close < 0) return undefined;
    const inner = rest.slice(1, close).trim();
    const after = rest.slice(close + 1).trimStart();
    if (after !== '' && !after.startsWith(';')) return undefined;
    return inner === '' ? undefined : normalizeClauses(inner);
  }

  if (!/^[<>=!~]/.test(rest)) return undefined;
  const specifier = rest.split(';')[0]?.trim() ?? '';
  return specifier === '' ? undefined : normalizeClauses(specifier);
}

/**
 * Every comma-separated clause must be an operator plus one bounded version
 * token, so an extra word (`>=1 invalid`) rejects the whole requirement.
 */
function normalizeClauses(specifier: string): string | undefined {
  const clauses = specifier.split(',').map((clause) => clause.trim());
  if (clauses.some((clause) => !SPECIFIER_CLAUSE.test(clause))) return undefined;
  return clauses.map((clause) => clause.replace(/\s+/g, '')).join(',');
}

/** PEP 503 normalization, so `Foo_Bar`, `foo-bar`, and `foo.bar` are one distribution. */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

export function addUniqueDependency(
  run: ParseRun,
  seen: Set<string>,
  manifestPath: string,
  packageRootPath: string,
  requirement: Requirement,
  kind: DependencyKind,
  reference?: DependencyReference,
): void {
  const key = JSON.stringify([
    manifestPath,
    packageRootPath,
    normalizeName(requirement.name),
    kind,
    requirement.versionSpec ?? null,
    reference ?? null,
  ]);
  if (seen.has(key)) return;
  seen.add(key);
  run.addDependency({
    ecosystem: 'pip',
    name: requirement.name,
    ...(requirement.versionSpec === undefined ? {} : { versionSpec: requirement.versionSpec }),
    kind,
    manifestPath,
    packageRootPath,
    ...(reference === undefined ? {} : { reference }),
  });
}
