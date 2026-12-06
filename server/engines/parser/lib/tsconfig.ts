import { z } from 'zod';
import { directorySegments, joinRepoPath } from './paths';
import { MAX_SPECIFIER_LENGTH, type ParseRun } from './run';
import type { DiagnosticCode } from './types';

const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'] as const;
const MAX_EXTENDS_DEPTH = 10;
const MAX_PATHS_KEYS = 1_000;
const MAX_PATHS_TARGETS = 20;

const ConfigSchema = z.looseObject({
  extends: z.union([z.string(), z.array(z.string())]).optional(),
  compilerOptions: z
    .looseObject({ baseUrl: z.string().optional(), paths: z.unknown().optional() })
    .optional(),
});

const TargetsSchema = z.array(z.string());

interface PathsTable {
  /** Directory of the config that declared `paths`, the base when no `baseUrl` applies. */
  readonly declDir: string;
  readonly entries: ReadonlyMap<string, readonly string[]>;
}

interface Settings {
  /** Repo-relative directory, already resolved against the config that declared it. */
  readonly baseUrl: string | undefined;
  readonly paths: PathsTable | undefined;
}

interface OwnConfig extends Settings {
  readonly dir: string;
  readonly extends: readonly string[];
}

type ExtendsRef =
  | { readonly kind: 'skipped' }
  | { readonly kind: 'target'; readonly path: string; cyclic: boolean };

/** Repo-relative base paths for a bare specifier; each still needs candidate expansion. */
export interface BareTargets {
  /** Defined when a `paths` pattern matched: the targets to try, in order. */
  readonly paths: readonly string[] | undefined;
  readonly baseUrl: string | undefined;
}

const NO_SETTINGS: Settings = { baseUrl: undefined, paths: undefined };

/** Import-resolution settings for one JS/TS project, derived from its nearest config. */
export class ProjectConfig {
  readonly #settings: Settings;
  readonly #targets = new Map<string, BareTargets | undefined>();

  constructor(settings: Settings) {
    this.#settings = settings;
  }

  bareTargets(specifier: string): BareTargets | undefined {
    if (this.#targets.has(specifier)) return this.#targets.get(specifier);

    const { paths, baseUrl } = this.#settings;
    const matched = paths === undefined ? undefined : matchPaths(paths.entries, specifier);
    const root = baseUrl ?? paths?.declDir ?? '';
    const pathsBases =
      matched === undefined
        ? undefined
        : matched.targets
            .map((target) => joinRepoPath(root, fill(target, matched)))
            .filter((base): base is string => base !== null);
    const baseUrlBase = baseUrl === undefined ? undefined : joinRepoPath(baseUrl, specifier);

    const result: BareTargets | undefined =
      pathsBases === undefined && baseUrl === undefined
        ? undefined
        : { paths: pathsBases, baseUrl: baseUrlBase ?? undefined };
    this.#targets.set(specifier, result);
    return result;
  }
}

export interface TsConfigIndex {
  /** The project config that governs `path`, or `undefined` when no config applies. */
  forFile(path: string): ProjectConfig | undefined;
}

interface TextFile {
  readonly path: string;
  readonly content: string;
}

export function createTsConfigIndex(textFiles: readonly TextFile[], run: ParseRun): TsConfigIndex {
  return new ConfigResolver(textFiles, run);
}

class ConfigResolver implements TsConfigIndex {
  readonly #texts = new Map<string, string>();
  readonly #run: ParseRun;
  readonly #own = new Map<string, OwnConfig | null>();
  readonly #refs = new Map<string, readonly ExtendsRef[]>();
  readonly #effective = new Map<string, Settings>();
  readonly #projects = new Map<string, ProjectConfig>();
  readonly #reported = new Set<string>();

  constructor(textFiles: readonly TextFile[], run: ParseRun) {
    this.#run = run;
    for (const file of textFiles) this.#texts.set(file.path, file.content);

    const roots = textFiles.filter((file) => isConfigName(file.path)).map((file) => file.path);
    const color = new Map<string, 'grey' | 'black'>();
    for (const root of roots) {
      if (this.#run.stopIfCancelled()) return;
      this.detectCycles(root, 0, color);
    }
    for (const root of roots) {
      if (this.#run.stopIfCancelled()) return;
      this.settingsOf(root, 0);
    }
  }

  forFile(path: string): ProjectConfig | undefined {
    const configPath = this.nearestConfig(path);
    if (configPath === undefined) return undefined;

    let project = this.#projects.get(configPath);
    if (project === undefined) {
      project = new ProjectConfig(this.settingsOf(configPath, 0));
      this.#projects.set(configPath, project);
    }
    return project;
  }

  private nearestConfig(path: string): string | undefined {
    const parts = directorySegments(path);
    for (let depth = parts.length; depth >= 0; depth -= 1) {
      for (const name of CONFIG_NAMES) {
        const candidate = [...parts.slice(0, depth), name].join('/');
        if (this.#texts.has(candidate)) return candidate;
      }
    }
    return undefined;
  }

  /** Marks the extends edge that closes a loop, so later passes never follow it. */
  private detectCycles(path: string, depth: number, color: Map<string, 'grey' | 'black'>): void {
    if (this.#run.stopIfCancelled()) return;
    color.set(path, 'grey');
    for (const ref of this.refsOf(path)) {
      if (ref.kind !== 'target') continue;
      const state = color.get(ref.path);
      if (state === 'grey') {
        ref.cyclic = true;
        this.report(path, 'tsconfig_extends_cycle');
      } else if (state === undefined && depth < MAX_EXTENDS_DEPTH) {
        this.detectCycles(ref.path, depth + 1, color);
      }
    }
    color.set(path, 'black');
  }

  /** Memoized per (depth, config): the graph is acyclic after `detectCycles`, so this is linear. */
  private settingsOf(path: string, depth: number): Settings {
    if (this.#run.stopIfCancelled()) return NO_SETTINGS;
    const key = `${depth}\u0000${path}`;
    const cached = this.#effective.get(key);
    if (cached !== undefined) return cached;

    const own = this.ownConfig(path);
    let settings: Settings = NO_SETTINGS;
    if (own !== null) {
      for (const ref of this.refsOf(path)) {
        if (ref.kind !== 'target' || ref.cyclic) continue;
        if (depth >= MAX_EXTENDS_DEPTH) {
          this.#run.truncated = true;
          this.report(path, 'tsconfig_extends_too_deep');
          continue;
        }
        settings = overlay(settings, this.settingsOf(ref.path, depth + 1));
      }
      settings = overlay(settings, own);
    }
    this.#effective.set(key, settings);
    return settings;
  }

  private refsOf(path: string): readonly ExtendsRef[] {
    if (this.#run.stopIfCancelled()) return [];
    const memoized = this.#refs.get(path);
    if (memoized !== undefined) return memoized;

    const own = this.ownConfig(path);
    const refs = (own?.extends ?? []).map((reference): ExtendsRef => {
      const target = this.resolveExtends(own?.dir ?? '', reference);
      if (target === undefined) {
        this.report(path, 'tsconfig_extends_unsupported');
        return { kind: 'skipped' };
      }
      if (target === null) {
        this.report(path, 'tsconfig_extends_unresolved');
        return { kind: 'skipped' };
      }
      return { kind: 'target', path: target, cyclic: false };
    });
    this.#refs.set(path, refs);
    return refs;
  }

  /** `undefined`: a package or absolute reference that is not followed. `null`: not in the snapshot. */
  private resolveExtends(fromDir: string, reference: string): string | null | undefined {
    if (!reference.startsWith('./') && !reference.startsWith('../')) return undefined;
    const base = joinRepoPath(fromDir, reference);
    if (base === null) return null;
    for (const candidate of [base, `${base}.json`]) {
      if (this.#texts.has(candidate)) return candidate;
    }
    return null;
  }

  private ownConfig(path: string): OwnConfig | null {
    const memoized = this.#own.get(path);
    if (memoized !== undefined) return memoized;

    const parsed = this.parse(path);
    this.#own.set(path, parsed);
    return parsed;
  }

  private parse(path: string): OwnConfig | null {
    const content = this.#texts.get(path) ?? '';
    const dir = directorySegments(path).join('/');

    let raw: unknown;
    try {
      raw = Bun.JSONC.parse(content);
    } catch {
      return this.malformed(path);
    }
    const document = ConfigSchema.safeParse(raw);
    if (!document.success) return this.malformed(path);

    const options = document.data.compilerOptions;
    const references = document.data.extends;
    const extendsList = typeof references === 'string' ? [references] : (references ?? []);

    const entries = options?.paths === undefined ? undefined : this.readPaths(path, options.paths);
    if (options?.paths !== undefined && entries === undefined) return this.malformed(path);

    const baseUrl = options?.baseUrl === undefined ? undefined : joinRepoPath(dir, options.baseUrl);

    return {
      dir,
      extends: extendsList,
      baseUrl: baseUrl ?? undefined,
      paths: entries === undefined ? undefined : { declDir: dir, entries },
    };
  }

  private malformed(path: string): null {
    this.report(path, 'manifest_malformed');
    return null;
  }

  private readPaths(
    path: string,
    raw: unknown,
  ): ReadonlyMap<string, readonly string[]> | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;

    const pairs = Object.entries(raw);
    let capped = pairs.length > MAX_PATHS_KEYS;
    const entries = new Map<string, readonly string[]>();
    for (const [key, value] of pairs.slice(0, MAX_PATHS_KEYS)) {
      const targets = TargetsSchema.safeParse(value);
      if (!targets.success) return undefined;
      if (key.length > MAX_SPECIFIER_LENGTH) {
        capped = true;
        continue;
      }
      const kept = targets.data.filter((target) => target.length <= MAX_SPECIFIER_LENGTH);
      if (kept.length !== targets.data.length || kept.length > MAX_PATHS_TARGETS) capped = true;
      entries.set(key, kept.slice(0, MAX_PATHS_TARGETS));
    }

    if (capped) {
      this.#run.truncated = true;
      this.report(path, 'paths_capped');
    }
    return entries;
  }

  private report(path: string, code: DiagnosticCode): void {
    const key = `${path}\u0000${code}`;
    if (this.#reported.has(key)) return;
    this.#reported.add(key);
    this.#run.diagnose(path, code);
  }
}

function isConfigName(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name === 'tsconfig.json' || name === 'jsconfig.json';
}

function overlay(base: Settings, next: Settings): Settings {
  return {
    baseUrl: next.baseUrl ?? base.baseUrl,
    paths: next.paths ?? base.paths,
  };
}

interface PathsMatch {
  readonly targets: readonly string[];
  readonly captured: string | undefined;
}

/** The single-`*` pattern with the longest matching prefix wins; an exact key beats any pattern. */
function matchPaths(
  entries: ReadonlyMap<string, readonly string[]>,
  specifier: string,
): PathsMatch | undefined {
  let winner: (PathsMatch & { readonly prefix: number }) | undefined;
  for (const [pattern, targets] of entries) {
    const star = pattern.indexOf('*');
    if (star < 0) {
      if (pattern === specifier) return { targets, captured: undefined };
      continue;
    }
    if (pattern.indexOf('*', star + 1) >= 0) continue;

    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (specifier.length < prefix.length + suffix.length) continue;
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (winner !== undefined && prefix.length <= winner.prefix) continue;
    winner = {
      targets,
      captured: specifier.slice(prefix.length, specifier.length - suffix.length),
      prefix: prefix.length,
    };
  }
  return winner;
}

function fill(target: string, match: PathsMatch): string {
  const star = target.indexOf('*');
  if (star < 0 || match.captured === undefined) return target;
  return `${target.slice(0, star)}${match.captured}${target.slice(star + 1)}`;
}
