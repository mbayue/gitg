import { describe, expect, it } from 'bun:test';
import {
  needsIsland,
  QUESTION_KINDS,
  type QuestionTemplate,
  questionFor,
  resolveQuestions,
} from '@/modules/answer';
import { FOLDER_WORLD, PACKAGE_WORLD } from './world-fixtures';

describe('the fixed question wording', () => {
  it('is gitg’s own sentence around the Island gitg resolved', () => {
    expect(questionFor('dependents', '@zod/mini')).toBe('Who depends on @zod/mini?');
    expect(questionFor('dependencies', 'repository root')).toBe(
      'What does repository root depend on?',
    );
    expect(questionFor('contains', 'src')).toBe('What does src contain?');
  });

  it('asks the world-wide questions without any Island', () => {
    expect(questionFor('largest')).toBe('Where do the most files live?');
    expect(questionFor('diagnostics')).toBe('What went wrong during parsing?');
  });

  it('words the imports question for the level it is asked on', () => {
    expect(questionFor('imports', undefined, 'folders')).toBe(
      'Which folders import each other most?',
    );
    expect(questionFor('imports', undefined, 'packages')).toBe(
      'Which packages depend on each other most?',
    );
  });

  it('knows the kinds that need an Island', () => {
    expect(QUESTION_KINDS.filter(needsIsland)).toEqual(['dependencies', 'dependents', 'contains']);
    expect(QUESTION_KINDS.filter((kind) => !needsIsland(kind))).toEqual([
      'largest',
      'imports',
      'diagnostics',
    ]);
  });
});

describe('resolving a template against the World', () => {
  it('resolves an Island name to its stable key and keeps gitg’s wording', () => {
    const asked = resolveQuestions(PACKAGE_WORLD, [{ kind: 'dependents', island: '@zod/mini' }]);

    expect(asked).toEqual([
      {
        kind: 'dependents',
        islandKey: 'package:packages/mini',
        label: 'Who depends on @zod/mini?',
      },
    ]);
  });

  it('resolves a loose name, a path and a key the same way', () => {
    for (const island of ['mini', 'packages/mini', 'package:packages/mini', '  @ZOD/MINI  ']) {
      const asked = resolveQuestions(PACKAGE_WORLD, [{ kind: 'contains', island }]);
      expect(asked[0]?.islandKey).toBe('package:packages/mini');
    }
  });

  it('drops an Island the World does not hold and keeps the answerable ones', () => {
    const asked = resolveQuestions(PACKAGE_WORLD, [
      { kind: 'dependents', island: 'not-an-island' },
      { kind: 'largest' },
    ]);

    expect(asked).toEqual([{ kind: 'largest', label: 'Where do the most files live?' }]);
  });

  it('resolves the imports question from the World level, with no Island', () => {
    const asked = resolveQuestions(FOLDER_WORLD, [{ kind: 'imports' }]);

    expect(asked).toEqual([{ kind: 'imports', label: 'Which folders import each other most?' }]);
  });

  it('drops an Island question when there is no World at all', () => {
    const asked = resolveQuestions(null, [
      { kind: 'dependencies', island: 'repository root' },
      { kind: 'diagnostics' },
    ]);

    expect(asked.map((question) => question.kind)).toEqual(['diagnostics']);
  });

  it('never repeats a chip', () => {
    const templates: QuestionTemplate[] = [
      { kind: 'largest' },
      { kind: 'largest' },
      { kind: 'contains', island: '@zod/mini' },
      { kind: 'contains', island: 'packages/mini' },
    ];

    expect(resolveQuestions(PACKAGE_WORLD, templates)).toHaveLength(2);
  });

  it('rejects an unknown kind even when it reaches the resolver', () => {
    const asked = resolveQuestions(PACKAGE_WORLD, [
      { kind: 'everything' } as unknown as QuestionTemplate,
    ]);

    expect(asked).toEqual([]);
  });
});
