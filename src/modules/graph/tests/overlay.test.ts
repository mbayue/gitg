import { describe, expect, it } from 'bun:test';
import { complexityScoreOf, formatFileClassLabel, parseFileClassesParam } from '@/modules/graph';
import { node } from './graph-fixture';

describe('the file classes in an address', () => {
  it('are read in one order, without what is not a file class', () => {
    expect(parseFileClassesParam('test,source,nope')).toEqual(['source', 'test']);
    expect(parseFileClassesParam('bogus')).toBeUndefined();
    expect(parseFileClassesParam('')).toBeUndefined();
    expect(parseFileClassesParam(undefined)).toBeUndefined();
  });

  it('can name every class at once', () => {
    expect(parseFileClassesParam('all')).toEqual([]);
    expect(parseFileClassesParam(['all'])).toEqual([]);
  });

  it('have a name for people, and an unknown one keeps its own', () => {
    expect(formatFileClassLabel('entry')).toBe('Entry');
    expect(formatFileClassLabel('custom')).toBe('custom');
  });
});

describe('complexityScoreOf', () => {
  const scored = (complexityScore: number) =>
    node('file', 'file', 'src/a.ts', {
      metrics: { path: 'src/a.ts', loc: 10, importCount: 1, exportCount: 1, complexityScore },
    });

  it('reads the stored score, and nothing that is no score', () => {
    expect(complexityScoreOf(scored(5))).toBe(5);
    expect(complexityScoreOf(scored(0))).toBe(0);
    expect(complexityScoreOf(scored(Number.NaN))).toBeNull();
    expect(complexityScoreOf(scored(-1))).toBeNull();
    expect(complexityScoreOf(node('file', 'file', 'src/a.ts'))).toBeNull();
  });
});
