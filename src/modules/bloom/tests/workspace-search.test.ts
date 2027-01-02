import { describe, expect, it } from 'bun:test';
import { pictureSearch, workspaceLocation, workspaceSearchSchema } from '@/app/workspace-search';

describe('workspaceSearchSchema', () => {
  it('parses defaults and valid Bloom planting and colouring parameters', () => {
    expect(workspaceSearchSchema.parse({})).toEqual({
      view: undefined,
      node: undefined,
      line: undefined,
      kinds: undefined,
      classes: undefined,
      colorBy: undefined,
      plant: undefined,
      sizeBy: undefined,
      scope: undefined,
      trace: undefined,
      layout: undefined,
    });

    for (const plant of ['package', 'community'] as const) {
      for (const colorBy of ['community', 'complexity', 'type'] as const) {
        const parsed = workspaceSearchSchema.parse({ plant, colorBy, classes: 'all' });
        expect(parsed.plant).toBe(plant);
        expect(parsed.colorBy).toBe(colorBy);
        expect(parsed.classes).toBe('all');
      }
    }
  });

  it('drops invalid, unknown, and array inputs cleanly', () => {
    const parsed = workspaceSearchSchema.parse({
      plant: 'nonsense',
      colorBy: ['complexity'],
      view: 'other',
      line: -5,
    });
    expect(parsed.plant).toBeUndefined();
    expect(parsed.colorBy).toBeUndefined();
    expect(parsed.view).toBeUndefined();
    expect(parsed.line).toBeUndefined();
  });

  it('round-trips pictureSearch and preserves planting and colour across workspaceLocation', () => {
    const search = workspaceSearchSchema.parse({
      plant: 'package',
      colorBy: 'type',
      classes: 'test',
      node: 'file:src/App.tsx',
    });
    const picture = pictureSearch(search);
    expect(picture).toEqual({ plant: 'package', colorBy: 'type', classes: 'test' });
    expect(pictureSearch(workspaceSearchSchema.parse({}))).toEqual({});

    const loc = workspaceLocation('analysis-1', { owner: 'mbayue', repo: 'gitg' }, 'graph', search);
    expect(loc.search.plant).toBe('package');
    expect(loc.search.colorBy).toBe('type');
    expect(loc.search.node).toBe('src/App.tsx');
  });

  it('keeps the commit that the open one is compared with, and nothing that is not one', () => {
    const compare = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
    for (const sha of [compare, '0A1B2C3']) {
      const search = workspaceSearchSchema.parse({ compare: sha });
      expect(search.compare).toBe(sha);
      expect(pictureSearch(search)).toEqual({ compare: sha });
      const { search: kept } = workspaceLocation('analysis-1', undefined, 'files', search);
      expect(kept.compare).toBe(sha);
    }
    for (const wrong of ['main', '0a1b2c', `${compare}0`, ['0a1b2c3'], 1234567]) {
      expect(workspaceSearchSchema.parse({ compare: wrong }).compare).toBeUndefined();
    }
  });

  it('keeps the pull request only while something is compared', () => {
    const compare = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
    const search = workspaceSearchSchema.parse({ compare, pull: 7 });
    expect(pictureSearch(search)).toEqual({ compare, pull: 7 });
    expect(workspaceSearchSchema.parse({ compare, pull: 999_999_999 }).pull).toBe(999_999_999);
    expect(pictureSearch(workspaceSearchSchema.parse({ pull: 7 }))).toEqual({});
    for (const wrong of ['seven', 0, -1, 1.5, 1_000_000_000, [7]]) {
      expect(workspaceSearchSchema.parse({ pull: wrong }).pull).toBeUndefined();
    }
  });

  it('keeps the file list in the address, together with the open file', () => {
    const search = workspaceSearchSchema.parse({ view: 'files', node: 'file:src/a.ts' });
    expect(search.view).toBe('files');

    const short = workspaceLocation(
      'analysis-1',
      { owner: 'mbayue', repo: 'gitg' },
      'files',
      search,
    );
    expect(short.search).toMatchObject({ view: 'files', node: 'src/a.ts' });
    const graph = workspaceLocation(
      'analysis-1',
      { owner: 'mbayue', repo: 'gitg' },
      'graph',
      search,
    );
    expect(short.to).toBe(graph.to);
    expect(graph.search.view).toBeUndefined();

    const long = workspaceLocation('analysis-1', undefined, 'files', search);
    expect(long.search).toMatchObject({ view: 'files', node: 'file:src/a.ts' });
  });
});
