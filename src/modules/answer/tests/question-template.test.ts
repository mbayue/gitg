import { describe, expect, it } from 'bun:test';
import { MAX_QUESTION_LENGTH } from '@shared/ask-limits';
import {
  needsTarget,
  QUESTION_KINDS,
  type QuestionTemplate,
  questionFor,
  questionKey,
  resolveQuestions,
} from '@/modules/answer';
import { analysis, GRAPH_FIXTURE } from './fixtures';

const VIEW_WITH_PACKAGE = analysis({
  packages: [
    {
      ecosystem: 'npm',
      manager: 'npm',
      name: 'web',
      rootPath: 'apps/web',
      manifestPath: 'apps/web/package.json',
    },
  ],
});

describe('the fixed question wording', () => {
  it('is gitg’s own sentence around the target gitg resolved', () => {
    expect(questionFor('blast-radius', 'a.ts')).toBe('What is the blast radius of a.ts?');
    expect(questionFor('package-deps', 'web')).toBe('What does web depend on?');
  });

  it('asks the repository-wide questions without any target', () => {
    expect(questionFor('hubs')).toBe('Which files are the most connected?');
    expect(questionFor('communities')).toBe('How do files group into communities?');
    expect(questionFor('file-kinds')).toBe('What kinds of files are in this repository?');
    expect(questionFor('packages')).toBe('Which packages are in this repository?');
    expect(questionFor('shared-deps')).toBe('Which dependencies are shared by the most packages?');
    expect(questionFor('diagnostics')).toBe('What issues were found during analysis?');
  });

  it('knows the kinds that need a target', () => {
    expect(QUESTION_KINDS.filter(needsTarget)).toEqual(['blast-radius', 'package-deps']);
    expect(QUESTION_KINDS.filter((kind) => !needsTarget(kind))).toEqual([
      'hubs',
      'communities',
      'file-kinds',
      'packages',
      'shared-deps',
      'diagnostics',
    ]);
  });
});

describe('resolving a template against the graph and analysis', () => {
  it('resolves a blast-radius target loosely to its canonical path', () => {
    for (const target of ['a.ts', 'src/a.ts', 'file-a']) {
      const asked = resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, [
        { kind: 'blast-radius', target },
      ]);
      expect(asked).toEqual([
        {
          kind: 'blast-radius',
          target: 'src/a.ts',
          label: 'What is the blast radius of a.ts?',
        },
      ]);
    }
  });

  it('drops a blast-radius target the graph does not hold', () => {
    const asked = resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, [
      { kind: 'blast-radius', target: 'invented.ts' },
      { kind: 'hubs' },
    ]);

    expect(asked).toEqual([{ kind: 'hubs', label: 'Which files are the most connected?' }]);
  });

  it('drops a targeted question when there is no graph at all', () => {
    const asked = resolveQuestions(null, VIEW_WITH_PACKAGE, [
      { kind: 'blast-radius', target: 'src/a.ts' },
      { kind: 'diagnostics' },
    ]);

    expect(asked.map((question) => question.kind)).toEqual(['diagnostics']);
  });

  it('resolves a package-deps target against the stored packages', () => {
    for (const target of ['web', 'apps/web']) {
      const asked = resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, [
        { kind: 'package-deps', target },
      ]);
      expect(asked).toEqual([
        { kind: 'package-deps', target: 'web', label: 'What does web depend on?' },
      ]);
    }
  });

  it('resolves a graph package node through the stored package at its root path', () => {
    // `web` names the graph node (label `web`, path `apps/web`) but no stored
    // package label, so the chip uses the stored package's own label.
    const view = analysis({
      packages: [
        {
          ecosystem: 'npm',
          manager: 'npm',
          name: '@acme/site',
          rootPath: 'apps/web',
          manifestPath: 'apps/web/package.json',
        },
      ],
    });
    const asked = resolveQuestions(GRAPH_FIXTURE, view, [{ kind: 'package-deps', target: 'web' }]);

    expect(asked).toEqual([
      { kind: 'package-deps', target: '@acme/site', label: 'What does @acme/site depend on?' },
    ]);
  });

  it('drops a graph package node that no stored package backs', () => {
    const asked = resolveQuestions(GRAPH_FIXTURE, analysis({ packages: null }), [
      { kind: 'package-deps', target: 'web' },
    ]);

    expect(asked).toEqual([]);
  });

  it('accepts a target as long as the question it was copied from', () => {
    const deep = `${'deep/'.repeat(30)}file.ts`;
    const graph = {
      ...GRAPH_FIXTURE,
      nodes: [
        ...GRAPH_FIXTURE.nodes,
        { key: 'file-deep', attributes: { kind: 'file' as const, path: deep, label: 'file.ts' } },
      ],
    };

    expect(deep.length).toBeGreaterThan(80);
    expect(
      resolveQuestions(graph, VIEW_WITH_PACKAGE, [{ kind: 'blast-radius', target: deep }]),
    ).toEqual([
      { kind: 'blast-radius', target: deep, label: 'What is the blast radius of file.ts?' },
    ]);
    expect(
      resolveQuestions(graph, VIEW_WITH_PACKAGE, [
        { kind: 'blast-radius', target: 'x'.repeat(MAX_QUESTION_LENGTH + 1) },
      ]),
    ).toEqual([]);
  });

  it('drops a package-deps target that is a file, not a package', () => {
    const asked = resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, [
      { kind: 'package-deps', target: 'a.ts' },
    ]);

    expect(asked).toEqual([]);
  });

  it('drops a targeted kind that carries no target', () => {
    expect(resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, [{ kind: 'blast-radius' }])).toEqual(
      [],
    );
  });

  it('resolves repository-wide kinds even while the graph is loading', () => {
    const asked = resolveQuestions(null, null, [{ kind: 'communities' }, { kind: 'file-kinds' }]);

    expect(asked.map((question) => question.kind)).toEqual(['communities', 'file-kinds']);
  });

  it('never repeats a chip', () => {
    const templates: QuestionTemplate[] = [
      { kind: 'hubs' },
      { kind: 'hubs' },
      { kind: 'blast-radius', target: 'a.ts' },
      { kind: 'blast-radius', target: 'src/a.ts' },
    ];

    expect(resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, templates)).toHaveLength(2);
  });

  it('keeps two files that share a name as two chips, each worded by its path', () => {
    const indexA = {
      key: 'index-a',
      attributes: { kind: 'file' as const, path: 'apps/a/index.ts', label: 'index.ts' },
    };
    const indexB = {
      key: 'index-b',
      attributes: { kind: 'file' as const, path: 'apps/b/index.ts', label: 'index.ts' },
    };
    const graph = { ...GRAPH_FIXTURE, nodes: [...GRAPH_FIXTURE.nodes, indexA, indexB] };

    const asked = resolveQuestions(graph, VIEW_WITH_PACKAGE, [
      { kind: 'blast-radius', target: 'apps/a/index.ts' },
      { kind: 'blast-radius', target: 'apps/b/index.ts' },
      { kind: 'blast-radius', target: 'a.ts' },
    ]);

    expect(asked).toEqual([
      {
        kind: 'blast-radius',
        target: 'apps/a/index.ts',
        label: 'What is the blast radius of apps/a/index.ts?',
      },
      {
        kind: 'blast-radius',
        target: 'apps/b/index.ts',
        label: 'What is the blast radius of apps/b/index.ts?',
      },
      { kind: 'blast-radius', target: 'src/a.ts', label: 'What is the blast radius of a.ts?' },
    ]);
    expect(new Set(asked.map(questionKey)).size).toBe(3);
  });

  it('rejects an unknown kind even when it reaches the resolver', () => {
    const asked = resolveQuestions(GRAPH_FIXTURE, VIEW_WITH_PACKAGE, [
      { kind: 'everything' } as unknown as QuestionTemplate,
    ]);

    expect(asked).toEqual([]);
  });
});
