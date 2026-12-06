import { z } from 'zod';
import { baseName, directorySegments, normalizeRepoPath } from '../paths';
import type { ParseRun } from '../run';
import type { DependencyKind } from '../types';

const DEPENDENCY_SCHEMA = z.object({
  groupId: z.string().min(1),
  artifactId: z.string().min(1),
  version: z.string().optional(),
  scope: z.string().optional(),
  optional: z.string().optional(),
});

export function isPomPath(path: string): boolean {
  return baseName(path) === 'pom.xml';
}

/**
 * Maven is parsed with the runtime's `Bun.XML.parse`: it rejects malformed XML,
 * never reads external entities, and bounds entity expansion and nesting. A
 * single child element arrives as a value, not an array, so every list is
 * normalized before use.
 */
export function parsePom(path: string, content: string, run: ParseRun): void {
  let document: unknown;
  try {
    document = Bun.XML.parse(content);
  } catch {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  const documentTable = asTable(document);
  const project = documentTable === undefined ? undefined : asTable(documentTable.project);
  if (project === undefined) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  const packageRoot = directorySegments(path).join('/');
  if (packageRoot === '') {
    const name = projectName(project);
    run.addPackage({
      ecosystem: 'maven',
      manager: 'maven',
      ...(name === undefined ? {} : { name }),
      rootPath: '',
      manifestPath: path,
    });
  }

  let malformed = false;
  malformed = recordModules(project.modules, path, run) || malformed;
  malformed = recordDependencies(project.dependencies, path, packageRoot, run) || malformed;
  if (malformed) run.diagnose(path, 'manifest_malformed');
}

function recordModules(value: unknown, path: string, run: ParseRun): boolean {
  if (value === undefined) return false;
  const table = asTable(value);
  if (table === undefined) return true;

  let malformed = false;
  for (const entry of toArray(table.module)) {
    if (typeof entry !== 'string' || entry === '') {
      malformed = true;
      continue;
    }

    const rootPath = normalizeRepoPath([...directorySegments(path), ...entry.split('/')]);
    if (rootPath === null) {
      malformed = true;
      continue;
    }

    run.addPackage({
      ecosystem: 'maven',
      manager: 'maven',
      rootPath,
      manifestPath: rootPath === '' ? 'pom.xml' : `${rootPath}/pom.xml`,
    });
  }
  return malformed;
}

function recordDependencies(
  value: unknown,
  path: string,
  packageRoot: string,
  run: ParseRun,
): boolean {
  if (value === undefined) return false;
  const table = asTable(value);
  if (table === undefined) return true;

  let malformed = false;
  for (const entry of toArray(table.dependency)) {
    const parsed = DEPENDENCY_SCHEMA.safeParse(entry);
    if (!parsed.success) {
      malformed = true;
      continue;
    }

    const { groupId, artifactId, version, scope, optional } = parsed.data;
    run.addDependency({
      ecosystem: 'maven',
      name: `${groupId}:${artifactId}`,
      ...(version === undefined || version === '' ? {} : { versionSpec: version }),
      kind: dependencyKind(scope, optional),
      manifestPath: path,
      packageRootPath: packageRoot,
    });
  }
  return malformed;
}

function dependencyKind(scope: string | undefined, optional: string | undefined): DependencyKind {
  if (optional === 'true') return 'optional';
  if (scope === 'test') return 'dev';
  return 'prod';
}

function projectName(project: Record<string, unknown>): string | undefined {
  const groupId = typeof project.groupId === 'string' ? project.groupId : undefined;
  const artifactId = typeof project.artifactId === 'string' ? project.artifactId : undefined;
  if (artifactId === undefined || artifactId === '') return undefined;
  return groupId === undefined || groupId === '' ? artifactId : `${groupId}:${artifactId}`;
}

function toArray(value: unknown): readonly unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function asTable(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}
