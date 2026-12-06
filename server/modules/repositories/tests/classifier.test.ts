import { describe, expect, it } from 'bun:test';
import { classifyFile, FILE_CLASSES } from '../index';

describe('FILE_CLASSES', () => {
  it('contains exactly the 7 file categories', () => {
    expect([...FILE_CLASSES]).toEqual([
      'entry',
      'source',
      'test',
      'config',
      'doc',
      'asset',
      'other',
    ]);
  });
});

describe('classifyFile fileClass', () => {
  it.each([
    'src/main.ts',
    'src/index.tsx',
    'index.js',
    'server.ts',
    'src/App.tsx',
    'cmd/app/main.go',
  ])('classifies %p as an entry point', (path) => {
    expect(classifyFile(path).fileClass).toBe('entry');
  });

  it.each(['src/utils.ts', 'lib/helpers.py', 'pkg/service.go', 'src/styles.css'])(
    'classifies %p as source',
    (path) => {
      expect(classifyFile(path).fileClass).toBe('source');
    },
  );

  it.each([
    'src/utils.test.ts',
    'tests/foo.py',
    'src/__tests__/a.tsx',
    'internal/foo_test.go',
    'spec/thing.spec.js',
  ])('classifies %p as test', (path) => {
    expect(classifyFile(path).fileClass).toBe('test');
  });

  it.each([
    '.github/workflows/ci.yml',
    'vite.config.ts',
    '.env.example',
    'eslint.config.js',
    'Makefile',
  ])('classifies %p as config', (path) => {
    expect(classifyFile(path).fileClass).toBe('config');
  });

  it.each(['README.md', 'docs/guide.md', 'LICENSE', 'CHANGELOG.md', 'docs/notes.rst'])(
    'classifies %p as doc',
    (path) => {
      expect(classifyFile(path).fileClass).toBe('doc');
    },
  );

  it.each(['public/logo.png', 'assets/font.woff2', 'icon.svg', 'media/demo.mp4'])(
    'classifies %p as asset',
    (path) => {
      expect(classifyFile(path).fileClass).toBe('asset');
    },
  );

  it.each(['data/records.dat', 'package-lock.json', 'pnpm-lock.yaml', 'mystery.unknownext'])(
    'classifies %p as other',
    (path) => {
      expect(classifyFile(path).fileClass).toBe('other');
    },
  );

  it('classifies a test file that looks like an entry point as test', () => {
    expect(classifyFile('src/index.test.ts').fileClass).toBe('test');
  });

  it('does not classify config files or stylesheets matching entry prefixes as entry points', () => {
    expect(classifyFile('app.config.ts').fileClass).toBe('config');
    expect(classifyFile('config/server.ts').fileClass).toBe('config');
    expect(classifyFile('config/main.ts').fileClass).toBe('config');
    expect(classifyFile('main.css').fileClass).toBe('source');
    expect(classifyFile('app.css').fileClass).toBe('source');
  });
});

describe('classifyFile isManifest', () => {
  it.each([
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
    'packages/app/package.json',
  ])('flags %p as a manifest', (path) => {
    expect(classifyFile(path).isManifest).toBe(true);
  });

  it.each([
    'src/index.ts',
    'package-lock.json',
    'pnpm-lock.yaml',
    'go.sum',
    'README.md',
    'docker-compose.yml',
  ])('does not flag %p as a manifest', (path) => {
    expect(classifyFile(path).isManifest).toBe(false);
  });

  it('classifies manifests as config files', () => {
    expect(classifyFile('package.json').fileClass).toBe('config');
    expect(classifyFile('Dockerfile').fileClass).toBe('config');
    expect(classifyFile('dockerfile')).toEqual({
      fileClass: 'config',
      isManifest: true,
      language: 'Dockerfile',
    });
  });
});

describe('classifyFile language', () => {
  it.each([
    ['src/index.ts', 'TypeScript'],
    ['src/App.tsx', 'TypeScript'],
    ['scripts/build.mjs', 'JavaScript'],
    ['main.py', 'Python'],
    ['pkg/service.go', 'Go'],
    ['src/lib.rs', 'Rust'],
    ['Main.java', 'Java'],
    ['package.json', 'JSON'],
    ['pnpm-workspace.yaml', 'YAML'],
    ['Cargo.toml', 'TOML'],
    ['Dockerfile', 'Dockerfile'],
    ['build.gradle', 'Gradle'],
    ['build.gradle.kts', 'Kotlin'],
    ['README.md', 'Markdown'],
    ['go.mod', 'Go'],
    ['lib/helpers.rb', 'Ruby'],
  ])('detects %p as %p', (path, language) => {
    expect(classifyFile(path).language).toBe(language);
  });

  it.each([
    'public/logo.png',
    'LICENSE',
    'data/records.dat',
    '.gitignore',
    'constructor',
    'file.toString',
  ])('returns a null language for %p', (path) => {
    expect(classifyFile(path).language).toBeNull();
  });
});
