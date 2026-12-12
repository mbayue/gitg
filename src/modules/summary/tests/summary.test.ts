import { describe, expect, it } from 'bun:test';
import type { AnalysisView } from '@/api/contracts';
import { formatCompletedAt, summaryView } from '@/modules/summary';

const COMMIT_SHA = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PAGE_LOADED_AT = Date.parse('2026-12-11T14:36:04.000Z');

function analysis(overrides: Partial<AnalysisView> = {}): AnalysisView {
  return {
    id: '11111111-2222-4333-8444-555555555555',
    repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
    commitSha: COMMIT_SHA,
    ref: 'main',
    status: 'completed',
    stage: 'analysis.completed',
    progress: 100,
    errorCode: null,
    truncated: false,
    counts: { files: 28, folders: 20, nodes: 49, edges: 57 },
    packages: [
      {
        ecosystem: 'npm',
        manager: 'pnpm',
        name: 'gitg-mock',
        rootPath: '',
        manifestPath: 'package.json',
      },
    ],
    dependencies: [
      {
        ecosystem: 'npm',
        name: 'react',
        kind: 'prod',
        manifestPath: 'package.json',
        packageRootPath: '',
      },
    ],
    diagnostics: [],
    createdAt: '2026-12-11T14:35:00.000Z',
    updatedAt: '2026-12-11T14:36:03.788Z',
    startedAt: '2026-12-11T14:35:10.000Z',
    completedAt: '2026-12-11T14:36:03.788Z',
    ...overrides,
  };
}

describe('summary view model', () => {
  it('reads the repository, revision and short SHA from the stored analysis', () => {
    const model = summaryView(analysis(), { pageLoadedAt: PAGE_LOADED_AT });

    expect(model.repository).toBe('mock/gitg');
    expect(model.revision).toBe('main');
    expect(model.shortSha).toBe('b1a2c3d');
    expect(model.completedAt).toBe('2026-12-11T14:36:03.788Z');
  });

  it('counts files, packages, dependencies and diagnostics from the stored facts', () => {
    const model = summaryView(analysis(), { pageLoadedAt: PAGE_LOADED_AT });

    expect(model.counts).toEqual({ files: 28, packages: 1, dependencies: 1, diagnostics: 0 });
  });

  it('groups dependency counts per package root and keeps zero for a package without any', () => {
    const model = summaryView(
      analysis({
        packages: [
          {
            ecosystem: 'npm',
            manager: 'npm',
            name: '@acme/core',
            rootPath: 'packages/core',
            manifestPath: 'packages/core/package.json',
          },
          {
            ecosystem: 'cargo',
            manager: 'cargo',
            name: 'engine',
            rootPath: 'crates/engine',
            manifestPath: 'crates/engine/Cargo.toml',
          },
        ],
        dependencies: [
          {
            ecosystem: 'npm',
            name: 'react',
            kind: 'prod',
            manifestPath: 'packages/core/package.json',
            packageRootPath: 'packages/core',
          },
          {
            ecosystem: 'npm',
            name: 'typescript',
            kind: 'dev',
            manifestPath: 'packages/core/package.json',
            packageRootPath: 'packages/core',
          },
        ],
      }),
      { pageLoadedAt: PAGE_LOADED_AT },
    );

    expect(model.packages).toEqual([
      { name: '@acme/core', path: 'packages/core', ecosystem: 'npm', dependencies: 2 },
      { name: 'engine', path: 'crates/engine', ecosystem: 'cargo', dependencies: 0 },
    ]);
  });

  it('shows each package ecosystem from its manifest and nothing it does not carry', () => {
    const model = summaryView(analysis(), { pageLoadedAt: PAGE_LOADED_AT });

    expect(model.packages[0]?.ecosystem).toBe('npm');
    expect(Object.keys(model.packages[0] ?? {}).sort()).toEqual([
      'dependencies',
      'ecosystem',
      'name',
      'path',
    ]);
  });

  it('labels a root package path instead of showing an empty string', () => {
    const model = summaryView(analysis(), { pageLoadedAt: PAGE_LOADED_AT });

    expect(model.packages[0]?.path).toBe('Repository root');
  });

  it('falls back to the manifest path when a package has no name', () => {
    const model = summaryView(
      analysis({
        packages: [
          {
            ecosystem: 'docker',
            manager: 'docker',
            rootPath: '',
            manifestPath: 'Dockerfile',
          },
        ],
      }),
      { pageLoadedAt: PAGE_LOADED_AT },
    );

    expect(model.packages[0]?.name).toBe('Dockerfile');
  });

  it('keeps long package names whole rather than truncating them', () => {
    const longName = `@acme/${'very-long-package-name-'.repeat(6)}end`;
    const model = summaryView(
      analysis({
        packages: [
          {
            ecosystem: 'npm',
            manager: 'npm',
            name: longName,
            rootPath: 'packages/long',
            manifestPath: 'packages/long/package.json',
          },
        ],
      }),
      { pageLoadedAt: PAGE_LOADED_AT },
    );

    expect(model.packages[0]?.name).toBe(longName);
  });

  it('renders an analysis with no packages, dependencies or diagnostics as honest zeros', () => {
    const model = summaryView(
      analysis({ counts: null, packages: [], dependencies: [], diagnostics: [] }),
      { pageLoadedAt: PAGE_LOADED_AT },
    );

    expect(model.counts).toEqual({ files: null, packages: 0, dependencies: 0, diagnostics: 0 });
    expect(model.packages).toEqual([]);
    expect(model.diagnostics).toEqual([]);
  });

  it('treats missing collections on a completed analysis as empty, never invented', () => {
    const model = summaryView(
      analysis({ counts: null, packages: null, dependencies: null, diagnostics: null }),
      { pageLoadedAt: PAGE_LOADED_AT },
    );

    expect(model.counts.files).toBeNull();
    expect(model.packages).toEqual([]);
    expect(model.diagnostics).toEqual([]);
  });

  it('keeps diagnostics with a null path, so the view can say they cover the repository', () => {
    const model = summaryView(
      analysis({
        diagnostics: [{ path: null, code: 'diagnostics_capped', message: 'More were omitted.' }],
      }),
      { pageLoadedAt: PAGE_LOADED_AT },
    );

    expect(model.diagnostics).toEqual([
      { code: 'diagnostics_capped', path: null, message: 'More were omitted.' },
    ]);
  });

  it('passes the truncation flag through unchanged', () => {
    expect(
      summaryView(analysis({ truncated: true }), { pageLoadedAt: PAGE_LOADED_AT }).truncated,
    ).toBe(true);
    expect(summaryView(analysis(), { pageLoadedAt: PAGE_LOADED_AT }).truncated).toBe(false);
  });

  it('marks a result already saved when it completed before this page loaded', () => {
    const model = summaryView(analysis(), {
      pageLoadedAt: Date.parse('2026-12-11T14:40:00.000Z'),
    });

    expect(model.alreadySaved).toBe(true);
  });

  it('does not claim a result was already saved when it completed after this page loaded', () => {
    const model = summaryView(analysis(), {
      pageLoadedAt: Date.parse('2026-12-11T14:35:00.000Z'),
    });

    expect(model.alreadySaved).toBe(false);
  });

  it('says already saved for an unwatched result even when it finished after the page loaded', () => {
    const afterLoad = Date.parse('2026-12-11T14:35:00.000Z');

    expect(summaryView(analysis(), { pageLoadedAt: afterLoad, watched: false }).alreadySaved).toBe(
      true,
    );
    expect(summaryView(analysis(), { pageLoadedAt: afterLoad, watched: true }).alreadySaved).toBe(
      false,
    );
  });

  it('never claims an already-saved result when there is no completion time', () => {
    const model = summaryView(analysis({ completedAt: null }), { pageLoadedAt: PAGE_LOADED_AT });

    expect(model.alreadySaved).toBe(false);
    expect(model.completedAt).toBeNull();
  });
});

describe('completion time formatting', () => {
  it('formats an ISO timestamp deterministically for a fixed locale and zone', () => {
    expect(
      formatCompletedAt('2026-12-11T14:36:03.788Z', { locale: 'en-GB', timeZone: 'UTC' }),
    ).toBe('11 Dec 2026, 14:36');
  });

  it('returns null when the analysis has not completed', () => {
    expect(formatCompletedAt(null)).toBeNull();
  });
});
