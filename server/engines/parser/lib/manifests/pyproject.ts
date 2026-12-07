import { baseName, directorySegments } from '../paths';
import type { ParseRun } from '../run';
import type { DependencyKind } from '../types';
import { isRecord } from '../values';
import { addUniqueDependency, parseRequirement, readStringList } from './pep508';

const MAX_INCLUDE_DEPTH = 32;

export function isPyprojectPath(path: string): boolean {
  return baseName(path) === 'pyproject.toml';
}

export function parsePyproject(path: string, content: string, run: ParseRun): void {
  const packageRoot = directorySegments(path).join('/');
  const seen = new Set<string>();

  let document: unknown;
  try {
    document = parseToml(content);
  } catch {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  if (!isRecord(document)) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }
  const root = document;

  if (packageRoot === '') {
    const name = projectName(root);
    run.addPythonRootManifest({
      path,
      kind: 'pyproject',
      ...(name === undefined ? {} : { name }),
    });
  }

  let malformed = false;
  malformed = collectPep621(root.project, path, packageRoot, run, seen) || malformed;
  malformed =
    collectDependencyGroups(root['dependency-groups'], path, packageRoot, run, seen) || malformed;
  malformed = collectPoetry(root.tool, path, packageRoot, run, seen) || malformed;
  if (malformed) run.diagnose(path, 'manifest_malformed');
}

function collectPep621(
  project: unknown,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): boolean {
  if (project === undefined) return false;
  if (!isRecord(project)) return true;
  const table = project;

  let malformed = false;
  malformed = !addSpecifiers(table.dependencies, 'prod', path, packageRoot, run, seen) || malformed;

  const optional = table['optional-dependencies'];
  if (optional !== undefined) {
    if (!isRecord(optional)) {
      malformed = true;
    } else {
      for (const value of Object.values(optional)) {
        malformed = !addSpecifiers(value, 'optional', path, packageRoot, run, seen) || malformed;
      }
    }
  }

  return malformed;
}

function collectDependencyGroups(
  groups: unknown,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): boolean {
  if (groups === undefined) return false;
  if (!isRecord(groups)) return true;
  const table = groups;

  const definitions = new Map(Object.entries(table));
  let malformed = false;

  const visit = (group: string, stack: ReadonlySet<string>): void => {
    if (stack.has(group)) {
      malformed = true;
      return;
    }
    if (stack.size >= MAX_INCLUDE_DEPTH) {
      malformed = true;
      return;
    }

    const value = definitions.get(group);
    if (value === undefined) {
      // Only an `include-group` can reach an undefined group, so this is a
      // reference to a group the manifest never declares.
      malformed = true;
      return;
    }
    const list = readStringList(value);
    if (list === undefined) {
      const entries = Array.isArray(value) ? value : undefined;
      if (entries === undefined) {
        malformed = true;
        return;
      }
      for (const entry of entries) {
        const inner = isRecord(entry) ? entry : undefined;
        const include = inner?.['include-group'];
        if (typeof include === 'string') {
          visit(include, new Set([...stack, group]));
          continue;
        }
        if (typeof entry === 'string') {
          if (!addRequirement(entry, 'dev', path, packageRoot, run, seen)) malformed = true;
          continue;
        }
        malformed = true;
      }
      return;
    }

    for (const specifier of list) {
      if (!addRequirement(specifier, 'dev', path, packageRoot, run, seen)) malformed = true;
    }
  };

  for (const group of definitions.keys()) visit(group, new Set());
  return malformed;
}

function collectPoetry(
  tool: unknown,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): boolean {
  if (tool === undefined) return false;
  if (!isRecord(tool)) return true;
  const poetry = tool.poetry;
  if (poetry === undefined) return false;
  if (!isRecord(poetry)) return true;
  const table = poetry;

  let malformed = false;
  malformed =
    !addPoetryTable(table.dependencies, 'prod', path, packageRoot, run, seen) || malformed;
  malformed =
    !addPoetryTable(table['dev-dependencies'], 'dev', path, packageRoot, run, seen) || malformed;

  const groups = table.group;
  if (groups !== undefined) {
    if (!isRecord(groups)) {
      malformed = true;
    } else {
      for (const group of Object.values(groups)) {
        if (!isRecord(group)) {
          malformed = true;
          continue;
        }
        const groupValue = group;
        malformed =
          !addPoetryTable(groupValue.dependencies, 'dev', path, packageRoot, run, seen) ||
          malformed;
      }
    }
  }

  return malformed;
}

function addPoetryTable(
  table: unknown,
  kind: DependencyKind,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): boolean {
  if (table === undefined) return true;
  if (!isRecord(table)) return false;
  const entries = table;

  for (const [name, value] of Object.entries(entries)) {
    if (name === 'python') continue;
    const version = poetryVersion(value);
    const entryKind = poetryOptional(value) ? 'optional' : kind;
    addUniqueDependency(
      run,
      seen,
      path,
      packageRoot,
      version === undefined ? { name } : { name, versionSpec: version },
      entryKind,
    );
  }
  return true;
}

function poetryVersion(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const table = isRecord(value) ? value : undefined;
  const version = table?.version;
  return typeof version === 'string' ? version : undefined;
}

function poetryOptional(value: unknown): boolean {
  return isRecord(value) && value.optional === true;
}

function addSpecifiers(
  value: unknown,
  kind: DependencyKind,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): boolean {
  const list = readStringList(value);
  if (list === undefined) return false;
  let malformed = false;
  for (const specifier of list) {
    if (!addRequirement(specifier, kind, path, packageRoot, run, seen)) malformed = true;
  }
  return !malformed;
}

function addRequirement(
  specifier: string,
  kind: DependencyKind,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): boolean {
  const requirement = parseRequirement(specifier);
  if (requirement === undefined) return false;
  addUniqueDependency(run, seen, path, packageRoot, requirement, kind);
  return true;
}

function projectName(root: Record<string, unknown>): string | undefined {
  const project = isRecord(root.project) ? root.project : undefined;
  if (typeof project?.name === 'string') return project.name;

  const tool = isRecord(root.tool) ? root.tool : undefined;
  const poetry = tool !== undefined && isRecord(tool.poetry) ? tool.poetry : undefined;
  if (typeof poetry?.name === 'string') return poetry.name;

  return undefined;
}

function parseToml(content: string): object {
  try {
    return Bun.TOML.parse(content);
  } catch (error) {
    const sanitized = quoteOversizedIntegers(content);
    if (sanitized !== content) return Bun.TOML.parse(sanitized);
    throw error;
  }
}

/**
 * `Bun.TOML.parse` rejects integers outside +/- (2^53 - 1). Quote digit runs
 * longer than 15 digits outside strings and comments, then retry: as a value
 * this turns the integer into a string, and as a bare key a quoted key means
 * the same thing.
 */
function quoteOversizedIntegers(content: string): string {
  let out = '';
  let index = 0;
  while (index < content.length) {
    const char = content[index] ?? '';
    if (char === '#') {
      const newline = content.indexOf('\n', index);
      const stop = newline < 0 ? content.length : newline;
      out += content.slice(index, stop);
      index = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = stringEnd(content, index, char);
      out += content.slice(index, end);
      index = end;
      continue;
    }
    if (char >= '0' && char <= '9') {
      let end = index;
      while (end < content.length && /[0-9_]/.test(content[end] ?? '')) end += 1;
      const literal = content.slice(index, end);
      out += literal.replace(/_/g, '').length > 15 ? `"${literal}"` : literal;
      index = end;
      continue;
    }
    // A sign is part of an integer literal, so keep it inside the quotes too;
    // otherwise `-"18446744073709551616"` is not valid TOML.
    if (
      (char === '-' || char === '+') &&
      content[index + 1] !== undefined &&
      /[0-9]/.test(content[index + 1] ?? '')
    ) {
      let end = index + 1;
      while (end < content.length && /[0-9_]/.test(content[end] ?? '')) end += 1;
      const digits = content.slice(index + 1, end);
      out +=
        digits.replace(/_/g, '').length > 15 ? `"${char}${digits}"` : content.slice(index, end);
      index = end;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

function stringEnd(content: string, start: number, quote: string): number {
  // A triple-quoted (`"""` or `'''`) string is one span, so an oversized integer
  // quoted inside it is never touched.
  if (content.startsWith(quote.repeat(3), start)) {
    return multilineStringEnd(content, start + 3, quote);
  }

  let index = start + 1;
  while (index < content.length) {
    const char = content[index] ?? '';
    if (quote === '"' && char === '\\') {
      index += 2;
      continue;
    }
    index += 1;
    if (char === quote) return index;
  }
  return content.length;
}

function multilineStringEnd(content: string, start: number, quote: string): number {
  const delimiter = quote.repeat(3);
  let index = start;
  while (index < content.length) {
    const char = content[index] ?? '';
    if (quote === '"' && char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote && content.startsWith(delimiter, index)) {
      index += 3;
      // Up to two quotes may sit next to the closing delimiter as content.
      while (content[index] === quote) index += 1;
      return index;
    }
    index += 1;
  }
  return content.length;
}
