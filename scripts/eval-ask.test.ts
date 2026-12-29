import { describe, expect, it } from 'bun:test';
import { askPreviousSchema } from '../server/modules/ask';
import { answerLibrarySpec } from '../shared/answer-library.spec';
import { EVAL_CASES } from './eval-ask-cases';
import { gradeAnswer } from './eval-ask-grade';

function caseOf(id: string) {
  const found = EVAL_CASES.find((testCase) => testCase.id === id);
  if (found === undefined) throw new Error(`No case ${id}`);
  return found;
}

describe('the Ask question set', () => {
  it('has distinct ids and expects only components the library has', () => {
    expect(EVAL_CASES).toHaveLength(25);
    expect(new Set(EVAL_CASES.map((testCase) => testCase.id)).size).toBe(EVAL_CASES.length);
    const known = Object.keys(answerLibrarySpec.components);
    for (const testCase of EVAL_CASES) {
      for (const name of testCase.expect) expect(known).toContain(name);
    }
  });

  it('follows up on answers the route would accept', () => {
    const previous = EVAL_CASES.flatMap((testCase) => testCase.previous ?? []);
    expect(previous.length).toBeGreaterThan(0);
    for (const entry of previous) expect(askPreviousSchema.safeParse(entry).success).toBe(true);
  });
});

describe('gradeAnswer', () => {
  const dev = caseOf('dev-deps');

  it('passes the expected component with the copied value', () => {
    expect(gradeAnswer(dev, 'root = Stack([t])\nt = DependencyTable(null, "dev")').verdict).toBe(
      'pass',
    );
  });

  it('separates a wrong, a partial and a blank answer', () => {
    expect(gradeAnswer(dev, 'root = Stack([t])\nt = PackageTable()').verdict).toBe('wrong');
    expect(gradeAnswer(dev, 'root = Stack([t])\nt = DependencyTable()').verdict).toBe('wrong');
    expect(gradeAnswer(dev, 'root = Stack([t, x])\nt = DependencyTable(null, "dev")').verdict).toBe(
      'partial',
    );
    expect(gradeAnswer(dev, 'Here are the dev dependencies.').verdict).toBe('blank');
  });
});
