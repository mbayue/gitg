/**
 * Writes the example gardens of the home page.
 *
 *   bun scripts/grow-examples.ts
 *
 * Downloads each public repository as an archive, runs the real `Analysis` on
 * it, and keeps only what a picture needs: folders, lines of code and imports.
 * File names are left out. Needs network; run it by hand to refresh the file.
 */
import { fileURLToPath } from 'node:url';
import { buildGraph } from '@server/engines/graph';
import { createParserEngine } from '@server/engines/parser';
import { loadProductionParserInput } from '@server/modules/analyses';
import { extractTarballSnapshot } from '@server/modules/repositories';
import { growBloom } from '../src/modules/bloom';
import { type Example, packExample } from '../src/modules/bloom/examples';

const REPOSITORIES = [
  'facebook/react',
  'honojs/hono',
  'colinhacks/zod',
  'elysiajs/elysia',
  'mbayue/gitg',
] as const;
const TARGET = new URL('../src/modules/bloom/examples.json', import.meta.url);
/** For one repository, from the download to its graph. */
const DEADLINE_MS = 120_000;

const engine = await createParserEngine((await loadProductionParserInput()).input);

async function grow(name: string): Promise<Example> {
  const [owner = '', repo = ''] = name.split('/');
  const deadline = Date.now() + DEADLINE_MS;
  const signal = AbortSignal.timeout(DEADLINE_MS);
  const archive = await fetch(`https://codeload.github.com/${name}/tar.gz/HEAD`, { signal });
  if (!archive.ok || archive.body === null) throw new Error(`${name}: HTTP ${archive.status}`);
  const files = [...(await extractTarballSnapshot(archive.body, { signal })).files.values()];
  const parsed = await engine.parseSnapshot(
    files.map(({ path, content }) => ({ path, content })),
    { deadline },
  );
  const { graph } = buildGraph({
    repository: { owner, name: repo },
    files: files.map(({ path, size, fileClass }) => ({ path, size, fileClass })),
    parsed,
  });
  const { nodes, edges } = graph.export() as unknown as Pick<
    Parameters<typeof growBloom>[0],
    'nodes' | 'edges'
  >;
  return packExample(
    growBloom({ analysisId: '', sha: '', truncated: false, nodes, edges }, name),
    name,
  );
}

const examples: Example[] = [];
for (const name of REPOSITORIES) {
  const example = await grow(name);
  examples.push(example);
  process.stdout.write(`${name}: ${example.lines.length} files\n`);
}
await Bun.write(TARGET, `${JSON.stringify(examples)}\n`);
await Bun.$`bun x biome format --write ${fileURLToPath(TARGET)}`;
