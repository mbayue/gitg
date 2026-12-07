import { baseName, directorySegments } from '../paths';
import type { ParseRun } from '../run';
import { addUniqueDependency, parseRequirement, type Requirement } from './pep508';

const OPTION_PREFIX = /^-{1,2}/;
const OPTION_LINE = /^(--?[A-Za-z][A-Za-z0-9-]*)(?:\s+|=)?(.*)$/;
const EGG_NAME = /#egg=([A-Za-z0-9._-]+)/;
const VCS_PREFIX = /^(?:git|hg|svn|bzr)\+/;

export function isRequirementsPath(path: string): boolean {
  return baseName(path).toLowerCase() === 'requirements.txt';
}

export function parseRequirements(path: string, content: string, run: ParseRun): void {
  const packageRoot = directorySegments(path).join('/');
  const seen = new Set<string>();
  let malformed = false;

  if (packageRoot === '') run.addPythonRootManifest({ path, kind: 'requirements' });

  for (const logical of logicalLines(content)) {
    const line = requirementText(logical);
    if (line === '') continue;

    if (OPTION_PREFIX.test(line)) {
      recordOptionLine(line, path, packageRoot, run, seen);
      continue;
    }
    if (isReference(line)) {
      const requirement = vcsRequirement(line);
      if (requirement !== undefined) {
        addUniqueDependency(run, seen, path, packageRoot, requirement, 'prod');
      }
      continue;
    }

    const requirement = parseRequirement(line);
    if (requirement === undefined) {
      malformed = true;
      continue;
    }
    addUniqueDependency(run, seen, path, packageRoot, requirement, 'prod');
  }

  if (malformed) run.diagnose(path, 'manifest_malformed');
}

/**
 * `-r`/`-c` files, `-e` targets, and every other option line are recorded as
 * references and never followed: requirements content is never read again.
 */
function recordOptionLine(
  line: string,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): void {
  const match = OPTION_LINE.exec(line);
  if (match === null) return;
  const option = match[1] ?? '';
  const value = (match[2] ?? '').trim();

  if (
    option === '-r' ||
    option === '--requirement' ||
    option === '-c' ||
    option === '--constraint'
  ) {
    if (value !== '') {
      addUniqueDependency(run, seen, path, packageRoot, { name: value }, 'prod', 'requirements');
    }
    return;
  }

  if (option === '-e' || option === '--editable') {
    addUniqueDependency(
      run,
      seen,
      path,
      packageRoot,
      editableRequirement(value),
      'prod',
      'editable',
    );
    return;
  }

  addUniqueDependency(
    run,
    seen,
    path,
    packageRoot,
    value === '' ? { name: option } : { name: option, versionSpec: value },
    'prod',
    'option',
  );
}

function editableRequirement(target: string): Requirement {
  const egg = EGG_NAME.exec(target);
  if (egg?.[1] !== undefined) return { name: egg[1] };

  if (target === '' || target.startsWith('.') || target.startsWith('/')) {
    return { name: target === '' ? 'editable' : target };
  }

  const requirement = parseRequirement(target);
  if (requirement !== undefined) return requirement;
  return { name: target };
}

/** A plain (non-editable) VCS line names its distribution only through `#egg=`. */
function vcsRequirement(line: string): Requirement | undefined {
  if (!VCS_PREFIX.test(line)) return undefined;
  const egg = EGG_NAME.exec(line);
  return egg?.[1] === undefined ? undefined : { name: egg[1] };
}

function isReference(line: string): boolean {
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[^\]]*\])?\s*@/.test(line)) return false;
  if (line.startsWith('.') || line.startsWith('/')) return true;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(line)) return true;
  if (line.startsWith('git+')) return true;
  return /\.(?:whl|zip|tar\.gz|tgz)$/i.test(line);
}

function stripComment(line: string): string {
  const index = line.search(/(?:^|\s)#/);
  return index < 0 ? line : line.slice(0, index);
}

/**
 * Cuts the line at the first per-requirement pip option (` --no-binary=…`,
 * ` --config-settings …`, ` --hash …`) after dropping any inline comment, so an
 * option never leaks into the parsed version specifier.
 */
function requirementText(line: string): string {
  const code = stripComment(line);
  const option = code.search(/\s--?[A-Za-z]/);
  return (option < 0 ? code : code.slice(0, option)).trim();
}

/** Joins backslash continuations by collecting parts and joining once per logical line. */
function logicalLines(content: string): string[] {
  const lines: string[] = [];
  let parts: string[] = [];

  for (const raw of content.split(/\r?\n/)) {
    if (hasContinuation(raw)) {
      parts.push(raw.slice(0, -1));
      continue;
    }
    if (parts.length === 0) {
      lines.push(raw);
      continue;
    }
    parts.push(raw);
    lines.push(parts.join(' '));
    parts = [];
  }
  if (parts.length > 0) lines.push(parts.join(' '));
  return lines;
}

function hasContinuation(line: string): boolean {
  let backslashes = 0;
  for (let index = line.length - 1; index >= 0 && line[index] === '\\'; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}
