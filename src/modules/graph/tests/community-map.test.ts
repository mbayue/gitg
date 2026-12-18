import { expect, it } from 'bun:test';
import { communityMap, neighborMap, prominentLinks } from '../community-map';
import { node } from './graph-fixture';

it('packs dense communities without losing isolated nodes or changing input order', () => {
  const files = Array.from({ length: 544 }, (_, i) =>
    node(String(i), 'file', `${i}.ts`, { community: i < 420 ? i % 41 : i, importsIn: i }),
  );
  const before = files.map((file) => file.key);
  const positions = communityMap(files);
  expect(positions.size).toBe(files.length);
  expect(new Set([...positions.values()].map((p) => [p.x, p.y].join(','))).size).toBe(files.length);
  expect(files.map((file) => file.key)).toEqual(before);
  expect(communityMap(files)).toEqual(positions);
  const lookup = new Map(files.map((file) => [file.key, file]));
  const emphasized = prominentLinks(new Set(before), lookup);
  expect(emphasized.size).toBe(6);
  expect(emphasized.has('543')).toBe(true);
});

it('keeps reciprocal links at one position and separates imports from importers', () => {
  const coords = neighborMap('app', ['app', 'utils', 'both'], ['component', 'both', 'app']);
  expect(coords.size).toBe(4);
  expect(coords.get('app')).toEqual({ x: 0, y: 0 });
  expect(coords.get('utils')?.x).toBeLessThan(0);
  expect(coords.get('both')?.x).toBeLessThan(0);
  expect(coords.get('component')?.x).toBeGreaterThan(0);
});

it('deduplicates repeated node keys in neighborMap without distorting grid positions', () => {
  const deduped = neighborMap('app', ['u', 'v'], ['w', 'u']);
  const duplicated = neighborMap('app', ['u', 'u', 'v', 'v'], ['w', 'w', 'u', 'v']);
  expect(duplicated.size).toBe(4);
  expect([...duplicated.entries()]).toEqual([...deduped.entries()]);
});
