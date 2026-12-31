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
      node: 'file:src/App.tsx',
    });
    const picture = pictureSearch(search);
    expect(picture).toEqual({ plant: 'package', colorBy: 'type' });
    expect(pictureSearch(workspaceSearchSchema.parse({}))).toEqual({});

    const loc = workspaceLocation('analysis-1', { owner: 'mbayue', repo: 'gitg' }, 'graph', search);
    expect(loc.search.plant).toBe('package');
    expect(loc.search.colorBy).toBe('type');
    expect(loc.search.node).toBe('src/App.tsx');
  });
});
