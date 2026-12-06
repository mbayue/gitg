import { baseName, directorySegments } from '../paths';
import type { ParseRun } from '../run';
import { addUniqueDependency, parseRequirement } from './pep508';

const OPTION_PREFIX = /^-{1,2}/;

export function isRequirementsPath(path: string): boolean {
  return baseName(path).toLowerCase() === 'requirements.txt';
}

export function parseRequirements(path: string, content: string, run: ParseRun): void {
  const packageRoot = directorySegments(path).join('/');
  const seen = new Set<string>();
  let malformed = false;

  if (packageRoot === '') run.addPythonRootManifest({ path, kind: 'requirements' });

  for (const logical of logicalLines(content)) {
    const line = stripComment(logical)
      .replace(/\s--?hash=\S+/g, '')
      .trim();
    if (line === '') continue;

    if (OPTION_PREFIX.test(line)) {
      addEditable(line, path, packageRoot, run, seen);
      continue;
    }
    if (isReference(line)) continue;

    const requirement = parseRequirement(line);
    if (requirement === undefined) {
      malformed = true;
      continue;
    }
    addUniqueDependency(run, seen, path, packageRoot, requirement, 'prod');
  }

  if (malformed) run.diagnose(path, 'manifest_malformed');
}

function addEditable(
  line: string,
  path: string,
  packageRoot: string,
  run: ParseRun,
  seen: Set<string>,
): void {
  const match = /^--?(?:e|editable)(?:\s+|=)(.+)$/.exec(line);
  if (match === null) return;

  const target = match[1]?.trim() ?? '';
  const egg = /#egg=([A-Za-z0-9._-]+)/.exec(target);
  if (egg !== null && egg[1] !== undefined) {
    addUniqueDependency(run, seen, path, packageRoot, { name: egg[1] }, 'prod');
    return;
  }

  if (target === '' || target.startsWith('.') || target.startsWith('/')) return;
  const requirement = parseRequirement(target);
  if (requirement !== undefined)
    addUniqueDependency(run, seen, path, packageRoot, requirement, 'prod');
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

function logicalLines(content: string): string[] {
  const lines: string[] = [];
  let pending = '';
  for (const raw of content.split(/\r?\n/)) {
    const line = pending + raw;
    if (hasContinuation(line)) {
      pending = `${line.slice(0, -1)} `;
      continue;
    }
    pending = '';
    lines.push(line);
  }
  if (pending !== '') lines.push(pending);
  return lines;
}

function hasContinuation(line: string): boolean {
  let backslashes = 0;
  for (let index = line.length - 1; index >= 0 && line[index] === '\\'; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}
