import { baseName, directorySegments, normalizeRepoPath } from '../paths';
import { MAX_DEPENDENCIES_PER_MANIFEST, type ParseRun } from '../run';

const GO_MOD_DIRECTIVES: ReadonlySet<string> = new Set([
  'module',
  'go',
  'toolchain',
  'godebug',
  'require',
  'exclude',
  'replace',
  'retract',
  'tool',
  'ignore',
]);

const GO_WORK_DIRECTIVES: ReadonlySet<string> = new Set([
  'go',
  'toolchain',
  'use',
  'replace',
  'godebug',
]);

/** go.mod directives whose parenthesised form is accepted but its contents skipped. */
const GO_MOD_SKIP_BLOCKS: ReadonlySet<string> = new Set(['retract', 'tool', 'godebug', 'ignore']);

interface GoRequire {
  readonly path: string;
  readonly version: string;
  readonly indirect: boolean;
}

interface GoReplace {
  readonly from: string;
  readonly fromVersion?: string;
  readonly to: string;
  readonly toVersion?: string;
}

type GoBlock = 'require' | 'replace' | 'exclude' | 'use' | 'skip' | null;

export function isGoModPath(path: string): boolean {
  return baseName(path) === 'go.mod';
}

export function isGoWorkPath(path: string): boolean {
  return baseName(path) === 'go.work';
}

export function parseGoMod(path: string, content: string, run: ParseRun): void {
  const directory = directorySegments(path).join('/');
  const requires: GoRequire[] = [];
  const replaces: GoReplace[] = [];
  let modulePath: string | undefined;
  let malformed = false;
  let block: GoBlock = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const { code, comment } = splitComment(rawLine);
    const line = code.trim();
    if (line === '') continue;

    if (block !== null) {
      if (line === ')') {
        block = null;
        continue;
      }
      if (block === 'skip') continue;
      const tokens = tokenize(line);
      if (block === 'require') {
        const requirement = parseRequire(tokens, comment);
        if (requirement === undefined) malformed = true;
        else requires.push(requirement);
      } else if (block === 'replace') {
        const replacement = parseReplace(tokens);
        if (replacement === undefined) malformed = true;
        else replaces.push(replacement);
      }
      continue;
    }

    const tokens = tokenize(line);
    const directive = tokens[0];
    if (directive === undefined) continue;
    if (!GO_MOD_DIRECTIVES.has(directive)) {
      malformed = true;
      continue;
    }

    if (directive === 'require' || directive === 'replace' || directive === 'exclude') {
      if (tokens.length === 2 && tokens[1] === '(') {
        block = directive;
        continue;
      }
      if (directive === 'require') {
        const requirement = parseRequire(tokens.slice(1), comment);
        if (requirement === undefined) malformed = true;
        else requires.push(requirement);
      } else if (directive === 'replace') {
        const replacement = parseReplace(tokens.slice(1));
        if (replacement === undefined) malformed = true;
        else replaces.push(replacement);
      }
      continue;
    }

    if (GO_MOD_SKIP_BLOCKS.has(directive)) {
      if (tokens.length === 2 && tokens[1] === '(') block = 'skip';
      continue;
    }

    if (directive === 'module') {
      const value = tokens[1];
      if (value === undefined) {
        malformed = true;
        continue;
      }
      if (modulePath !== undefined) {
        malformed = true;
        continue;
      }
      modulePath = unquote(value);
    }
  }

  if (block !== null || modulePath === undefined) malformed = true;
  if (malformed) run.diagnose(path, 'manifest_malformed');
  if (modulePath === undefined) return;

  run.addGoModule({ modulePath, directory, manifestPath: path });
  recordGoDependencies(path, directory, requires, replaces, run);
}

export function parseGoWork(path: string, content: string, run: ParseRun): void {
  const baseSegments = directorySegments(path);
  const replaces: GoReplace[] = [];
  let useCount = 0;
  let replaceCount = 0;
  let malformed = false;
  let sawDirective = false;
  let block: GoBlock = null;

  const recordUseLine = (rawPath: string | undefined): void => {
    if (useCount >= MAX_DEPENDENCIES_PER_MANIFEST) {
      run.cap(path, 'dependencies_capped');
      return;
    }
    if (recordUse(path, baseSegments, rawPath, run)) useCount += 1;
    else malformed = true;
  };

  const recordReplaceLine = (tokens: readonly string[]): void => {
    if (replaceCount >= MAX_DEPENDENCIES_PER_MANIFEST) {
      run.cap(path, 'dependencies_capped');
      return;
    }
    const replacement = parseReplace(tokens);
    if (replacement === undefined) {
      malformed = true;
      return;
    }
    replaces.push(replacement);
    replaceCount += 1;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const { code } = splitComment(rawLine);
    const line = code.trim();
    if (line === '') continue;

    if (block !== null) {
      if (line === ')') {
        block = null;
        continue;
      }
      const tokens = tokenize(line);
      if (block === 'use') {
        recordUseLine(tokens[0]);
      } else if (block === 'replace') {
        recordReplaceLine(tokens);
      }
      continue;
    }

    const tokens = tokenize(line);
    const directive = tokens[0];
    if (directive === undefined) continue;
    sawDirective = true;
    if (!GO_WORK_DIRECTIVES.has(directive)) {
      malformed = true;
      continue;
    }

    if (directive === 'use' || directive === 'replace') {
      if (tokens.length === 2 && tokens[1] === '(') {
        block = directive;
        continue;
      }
      if (directive === 'use') {
        recordUseLine(tokens[1]);
      } else {
        recordReplaceLine(tokens.slice(1));
      }
    }
  }

  if (block !== null || !sawDirective) malformed = true;
  if (malformed) run.diagnose(path, 'manifest_malformed');

  for (const replace of replaces) {
    run.addGoWorkspaceReplace({
      workPath: path,
      from: replace.from,
      ...(replace.fromVersion === undefined ? {} : { fromVersion: replace.fromVersion }),
      to: replace.to,
      ...(replace.toVersion === undefined ? {} : { toVersion: replace.toVersion }),
    });
  }
}

/** Adds the Go `Package`s that are only known once every manifest has been parsed. */
export function finalizeGoManifests(run: ParseRun): void {
  const rootModule = run.goModules.find((module) => module.directory === '');
  if (rootModule !== undefined) {
    run.addPackage({
      ecosystem: 'go',
      manager: 'go',
      name: rootModule.modulePath,
      rootPath: '',
      manifestPath: rootModule.manifestPath,
    });
  }

  const missing = new Set<string>();
  for (const member of run.goWorkspaceMembers) {
    const module = run.goModules.find((candidate) => candidate.directory === member.directory);
    if (module === undefined) {
      missing.add(member.workPath);
      continue;
    }
    run.addPackage({
      ecosystem: 'go',
      manager: 'go',
      name: module.modulePath,
      rootPath: member.directory,
      manifestPath: module.manifestPath,
    });
  }
  for (const workPath of [...missing].sort()) run.diagnose(workPath, 'manifest_malformed');

  applyGoWorkspaceReplaces(run);
}

function recordUse(
  workPath: string,
  baseSegments: readonly string[],
  rawPath: string | undefined,
  run: ParseRun,
): boolean {
  if (rawPath === undefined) return false;
  const directory = normalizeRepoPath([...baseSegments, ...unquote(rawPath).split('/')]);
  if (directory === null) return false;
  run.addGoWorkspaceMember({ directory, workPath });
  return true;
}

function recordGoDependencies(
  manifestPath: string,
  packageRootPath: string,
  requires: readonly GoRequire[],
  replaces: readonly GoReplace[],
  run: ParseRun,
): void {
  // A version-qualified replace only applies to the require with that exact
  // version; an unversioned replace is the fallback for every version.
  const replaceFor = createReplaceResolver(replaces);

  const requiredNames = new Set<string>();
  for (const requirement of requires) {
    if (requiredNames.has(requirement.path)) continue;
    requiredNames.add(requirement.path);
    const replacement = replaceFor(requirement.path, requirement.version);
    run.addDependency({
      ecosystem: 'go',
      name: requirement.path,
      versionSpec: requirement.version,
      kind: 'prod',
      manifestPath,
      packageRootPath,
      ...(requirement.indirect ? { indirect: true } : {}),
      ...(replacement === undefined ? {} : { replacedBy: replacementText(replacement) }),
    });
  }

  for (const replacement of replaces) {
    if (requiredNames.has(replacement.from)) continue;
    run.addDependency({
      ecosystem: 'go',
      name: replacement.from,
      ...(replacement.fromVersion === undefined ? {} : { versionSpec: replacement.fromVersion }),
      kind: 'prod',
      manifestPath,
      packageRootPath,
      replacedBy: replacementText(replacement),
    });
  }
}

type ReplaceResolver = (name: string, version: string) => GoReplace | undefined;

/** Version-qualified replaces win for that exact version; an unversioned replace is the fallback. */
function createReplaceResolver(replaces: readonly GoReplace[]): ReplaceResolver {
  const unversioned = new Map<string, GoReplace>();
  const byVersion = new Map<string, Map<string, GoReplace>>();
  for (const replacement of replaces) {
    if (replacement.fromVersion === undefined) {
      if (!unversioned.has(replacement.from)) unversioned.set(replacement.from, replacement);
      continue;
    }
    let versions = byVersion.get(replacement.from);
    if (versions === undefined) {
      versions = new Map<string, GoReplace>();
      byVersion.set(replacement.from, versions);
    }
    if (!versions.has(replacement.fromVersion)) versions.set(replacement.fromVersion, replacement);
  }
  return (name, version) => byVersion.get(name)?.get(version) ?? unversioned.get(name);
}

/** A `go.work` replace applies to every module the workspace uses and wins over its `go.mod`. */
function applyGoWorkspaceReplaces(run: ParseRun): void {
  if (run.goWorkspaceReplaces.length === 0) return;

  const replacesByWork = new Map<string, GoReplace[]>();
  for (const replacement of run.goWorkspaceReplaces) {
    let replaces = replacesByWork.get(replacement.workPath);
    if (replaces === undefined) {
      replaces = [];
      replacesByWork.set(replacement.workPath, replaces);
    }
    replaces.push({
      from: replacement.from,
      ...(replacement.fromVersion === undefined ? {} : { fromVersion: replacement.fromVersion }),
      to: replacement.to,
      ...(replacement.toVersion === undefined ? {} : { toVersion: replacement.toVersion }),
    });
  }

  const membersByWork = new Map<string, string[]>();
  for (const member of run.goWorkspaceMembers) {
    let directories = membersByWork.get(member.workPath);
    if (directories === undefined) {
      directories = [];
      membersByWork.set(member.workPath, directories);
    }
    directories.push(member.directory);
  }

  const resolvers = new Map<string, ReplaceResolver>();
  for (const [workPath, replaces] of replacesByWork) {
    const replaceFor = createReplaceResolver(replaces);
    for (const directory of membersByWork.get(workPath) ?? []) {
      resolvers.set(directory, replaceFor);
    }
  }

  for (let index = 0; index < run.dependencies.length; index += 1) {
    const dependency = run.dependencies[index];
    if (dependency === undefined || dependency.ecosystem !== 'go') continue;
    const replaceFor = resolvers.get(dependency.packageRootPath);
    if (replaceFor === undefined) continue;
    const replacement = replaceFor(dependency.name, dependency.versionSpec ?? '');
    if (replacement === undefined) continue;
    run.dependencies[index] = { ...dependency, replacedBy: replacementText(replacement) };
  }
}

function replacementText(replacement: GoReplace): string {
  return replacement.toVersion === undefined
    ? replacement.to
    : `${replacement.to} ${replacement.toVersion}`;
}

function parseRequire(tokens: readonly string[], comment: string): GoRequire | undefined {
  const target = tokens[0];
  const version = tokens[1];
  if (target === undefined || version === undefined) return undefined;
  return {
    path: unquote(target),
    version: unquote(version),
    indirect: /\bindirect\b/.test(comment),
  };
}

function parseReplace(tokens: readonly string[]): GoReplace | undefined {
  const arrow = tokens.indexOf('=>');
  if (arrow <= 0) return undefined;
  const left = tokens.slice(0, arrow);
  const right = tokens.slice(arrow + 1);
  const from = left[0];
  const to = right[0];
  if (from === undefined || to === undefined || left.length > 2 || right.length > 2) {
    return undefined;
  }
  return {
    from: unquote(from),
    ...(left[1] === undefined ? {} : { fromVersion: unquote(left[1]) }),
    to: unquote(to),
    ...(right[1] === undefined ? {} : { toVersion: unquote(right[1]) }),
  };
}

/** Splits a line into code and a trailing `//` comment, respecting quoted strings. */
function splitComment(line: string): { readonly code: string; readonly comment: string } {
  let quote: '"' | '`' | null = null;
  let index = 0;
  while (index < line.length) {
    const char = line[index] ?? '';
    if (quote === null) {
      if (char === '"' || char === '`') {
        quote = char;
        index += 1;
        continue;
      }
      if (char === '/' && line[index + 1] === '/') {
        return { code: line.slice(0, index), comment: line.slice(index + 2) };
      }
      index += 1;
      continue;
    }
    if (quote === '"' && char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote) quote = null;
    index += 1;
  }
  return { code: line, comment: '' };
}

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let index = 0;

  const push = (): void => {
    if (current !== '') {
      tokens.push(current);
      current = '';
    }
  };

  while (index < text.length) {
    const char = text[index] ?? '';
    if (char === '"' || char === '`') {
      current += char;
      index += 1;
      while (index < text.length) {
        const inner = text[index] ?? '';
        current += inner;
        index += 1;
        if (char === '"' && inner === '\\' && index < text.length) {
          current += text[index] ?? '';
          index += 1;
          continue;
        }
        if (inner === char) break;
      }
      continue;
    }
    if (char === ' ' || char === '\t') {
      push();
      index += 1;
      continue;
    }
    if (char === '=' && text[index + 1] === '>') {
      push();
      tokens.push('=>');
      index += 2;
      continue;
    }
    current += char;
    index += 1;
  }

  push();
  return tokens;
}

function unquote(token: string): string {
  if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) {
    return token.slice(1, -1);
  }
  if (token.length >= 2 && token.startsWith('`') && token.endsWith('`')) {
    return token.slice(1, -1);
  }
  return token;
}
