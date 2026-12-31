import { type Bloom, growBloom } from './bloom';

const FOLDERS = 9;

/**
 * A flower of no `Repository` in particular, for screens that have none to show.
 * It is made up here, so it needs no download and is there without a connection.
 */
export function growPlainFlower(): Bloom {
  // The same made-up numbers every time.
  let seed = 7;
  const next = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const nodes = Array.from({ length: FOLDERS }, (_, folder) => {
    const longest = 260 + next(1500);
    return Array.from({ length: 13 + next(12) }, (_, file) => {
      const path = `${folder}/${String(file).padStart(2, '0')}`;
      const loc = 12 + Math.round(longest / (1 + file * 0.8));
      return {
        key: path,
        attributes: {
          kind: 'file' as const,
          path,
          label: path,
          fileClass: 'source' as const,
          metrics: { path, loc, importCount: 0, exportCount: 0, complexityScore: 0 },
        },
      };
    });
  }).flat();
  const edges = nodes.map(({ key }, index) => {
    // Mostly something nearby, sometimes anything at all.
    const target = next(3) === 0 ? next(nodes.length) : (index + 1 + next(9)) % nodes.length;
    return {
      key: String(index),
      source: key,
      target: nodes[target]?.key ?? key,
      attributes: { type: 'imports' as const },
    };
  });
  return growBloom({ analysisId: '', sha: '', truncated: false, nodes, edges }, '');
}
