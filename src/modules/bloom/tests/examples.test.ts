import { describe, expect, it } from 'bun:test';
import { growExample, loadExamples, packExample } from '../examples';
import { growBloom, growPlainFlower } from '../index';
import { graphOfChains } from './graph-fixture';

const FOLDERS = { 'src/lib': 40, 'src/routes': 25, docs: 6 };

describe('examples of the home page', () => {
  it('grows the same flower back from what was packed', () => {
    const bloom = growBloom(graphOfChains(FOLDERS), 'owner/repo');
    const grown = growExample(packExample(bloom, 'owner/repo'));
    expect(grown.files.length).toBe(bloom.files.length);
    expect(grown.imports).toEqual(bloom.imports);
    expect(grown.root.name).toBe(bloom.root.name);
    expect(grown.files.map(({ path }) => path.split('/').slice(0, -1).join('/'))).toEqual(
      bloom.files.map(({ path }) => path.split('/').slice(0, -1).join('/')),
    );
  });

  it('has five repositories, of which react is a garden', async () => {
    const examples = await loadExamples();
    expect(examples.map(({ name }) => name)).toEqual([
      'facebook/react',
      'honojs/hono',
      'colinhacks/zod',
      'elysiajs/elysia',
      'mbayue/gitg',
    ]);
    const [react] = examples;
    if (react === undefined) throw new Error('there is no first example');
    expect(growExample(react).root.garden?.flowers.length).toBeGreaterThan(5);
  });

  it('grows the plain flower the same way every time, in one flower', () => {
    const first = growPlainFlower();
    expect(first.root.garden).toBeNull();
    const again = growPlainFlower();
    expect(again.files).toEqual(first.files);
    expect(again.imports).toEqual(first.imports);
  });
});
