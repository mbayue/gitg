/** Deterministic, I/O-free file classification for repository snapshots. */

export const FILE_CLASSES = ['entry', 'source', 'test', 'config', 'doc', 'asset', 'other'] as const;

export type FileClass = (typeof FILE_CLASSES)[number];

export interface FileClassification {
  readonly fileClass: FileClass;
  readonly isManifest: boolean;
  readonly language: string | null;
}

export const MANIFEST_FILENAMES: ReadonlySet<string> = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'Cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'Pipfile',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Dockerfile',
]);

const MANIFEST_FILENAMES_LOWER: ReadonlySet<string> = new Set(
  [...MANIFEST_FILENAMES].map((name) => name.toLowerCase()),
);

const TEST_PATTERNS: readonly RegExp[] = [
  /\.test\./,
  /\.spec\./,
  /\/__tests__\//,
  /(^|\/)tests?\//,
  /_test\./,
  /_spec\./,
];

const ENTRY_PATTERNS: readonly RegExp[] = [
  /^(?:src\/)?(?:main|index|app|server)\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|go|rs|java)$/,
  /\/(?:main|index|app|server)\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|go|rs|java)$/,
  /^src\/App\.(?:tsx?|jsx?)$/,
];

const CONFIG_PATTERNS: readonly RegExp[] = [
  /^\.env/,
  /config/i,
  /\.config\./,
  /tsconfig/,
  /vite\.config/,
  /tailwind/,
  /eslint/,
  /prettier/,
  /\.github\//,
  /docker/i,
  /Makefile/,
  /CMakeLists/,
  /^\.editorconfig$/,
  /^\.gitignore$/,
  /^\.dockerignore$/,
];

const DOC_PATTERNS: readonly RegExp[] = [
  /README/i,
  /CHANGELOG/i,
  /LICENSE/i,
  /CONTRIBUTING/i,
  /NOTICE/i,
  /AUTHORS/i,
  /\.(md|mdx|rst|txt)$/i,
];

const ASSET_PATTERN =
  /\.(png|jpe?g|gif|svg|ico|webp|avif|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|flac|pdf|zip|gz|tar)$/i;

export const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'pyi',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'rb',
  'php',
  'cs',
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'hh',
  'm',
  'mm',
  'scala',
  'swift',
  'dart',
  'zig',
  'lua',
  'pl',
  'pm',
  'r',
  'ex',
  'exs',
  'erl',
  'hrl',
  'clj',
  'cljs',
  'cljc',
  'sql',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'psm1',
  'vue',
  'svelte',
  'astro',
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'styl',
  'proto',
  'graphql',
  'gql',
  'gradle',
  'groovy',
  'cmake',
  'tf',
  'tfvars',
  'hcl',
  'nix',
  'elm',
]);

const LANGUAGE_BY_FILENAME: Readonly<Record<string, string>> = {
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  'cmakelists.txt': 'CMake',
  'go.mod': 'Go',
  'go.sum': 'Go',
  pipfile: 'TOML',
  gemfile: 'Ruby',
  rakefile: 'Ruby',
};

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  pyi: 'Python',
  go: 'Go',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  kts: 'Kotlin',
  rb: 'Ruby',
  php: 'PHP',
  cs: 'C#',
  c: 'C',
  h: 'C',
  cc: 'C++',
  cpp: 'C++',
  cxx: 'C++',
  hpp: 'C++',
  hh: 'C++',
  m: 'Objective-C',
  mm: 'Objective-C++',
  scala: 'Scala',
  swift: 'Swift',
  dart: 'Dart',
  zig: 'Zig',
  lua: 'Lua',
  r: 'R',
  ex: 'Elixir',
  exs: 'Elixir',
  erl: 'Erlang',
  hrl: 'Erlang',
  clj: 'Clojure',
  cljs: 'Clojure',
  cljc: 'Clojure',
  sql: 'SQL',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  fish: 'Shell',
  ps1: 'PowerShell',
  psm1: 'PowerShell',
  vue: 'Vue',
  svelte: 'Svelte',
  astro: 'Astro',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'SCSS',
  less: 'Less',
  styl: 'Stylus',
  proto: 'Protocol Buffers',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  gradle: 'Gradle',
  groovy: 'Groovy',
  cmake: 'CMake',
  tf: 'Terraform',
  tfvars: 'Terraform',
  hcl: 'HCL',
  nix: 'Nix',
  elm: 'Elm',
  json: 'JSON',
  jsonc: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  ini: 'INI',
  md: 'Markdown',
  mdx: 'MDX',
  rst: 'reStructuredText',
  txt: 'Text',
};

function basename(path: string): string {
  return path.split('/').pop() ?? path;
}

function extension(path: string): string {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  return dot === -1 ? '' : base.slice(dot + 1).toLowerCase();
}

export function isManifestPath(path: string): boolean {
  return MANIFEST_FILENAMES_LOWER.has(basename(path).toLowerCase());
}

/** Deterministic language for a path, or `null` when it cannot be inferred. */
export function languageForPath(path: string): string | null {
  const base = basename(path).toLowerCase();
  const byName = Object.hasOwn(LANGUAGE_BY_FILENAME, base) ? LANGUAGE_BY_FILENAME[base] : undefined;
  if (byName !== undefined) return byName;

  const ext = extension(path);
  if (ext.length === 0) return null;
  return Object.hasOwn(LANGUAGE_BY_EXTENSION, ext) ? (LANGUAGE_BY_EXTENSION[ext] ?? null) : null;
}

/**
 * Classify a repository-relative path into one of the 7 `FileClass` values plus
 * its manifest flag and inferred language. Manifests are always `config`.
 * Deterministic order: manifest, test, config, entry, doc, asset, source, other.
 */
export function classifyFile(path: string): FileClassification {
  const fileClass = classifyPath(path);
  return {
    fileClass,
    isManifest: isManifestPath(path),
    language: languageForPath(path),
  };
}

function classifyPath(path: string): FileClass {
  const base = basename(path);

  if (isManifestPath(path)) return 'config';

  const inTestTree = TEST_PATTERNS.some((pattern) => pattern.test(path) || pattern.test(base));
  if (inTestTree) return 'test';

  if (CONFIG_PATTERNS.some((pattern) => pattern.test(path) || pattern.test(base))) return 'config';

  if (ENTRY_PATTERNS.some((pattern) => pattern.test(path))) return 'entry';

  if (DOC_PATTERNS.some((pattern) => pattern.test(path) || pattern.test(base))) return 'doc';
  if (ASSET_PATTERN.test(path)) return 'asset';

  const ext = extension(path);
  if (SOURCE_EXTENSIONS.has(ext)) return 'source';

  return 'other';
}
