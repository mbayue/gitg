import { describe, expect, it } from 'bun:test';
import { buildFileTree, findImportantFiles, type SnapshotFile, type TreeNode } from '../index';

function file(path: string, size = 1): SnapshotFile {
  return { path, size, isBinary: false, contentTruncated: false };
}

describe('findImportantFiles', () => {
  it('ranks manifests, entry points, and source before docs, tests, and assets', () => {
    const files: SnapshotFile[] = [
      file('README.md'),
      file('package.json'),
      file('src/index.ts'),
      file('src/utils.ts'),
      file('src/deep/nested/file.ts'),
      file('src/utils.test.ts'),
      file('public/logo.png'),
    ];

    expect(findImportantFiles(files)).toEqual([
      'package.json',
      'src/index.ts',
      'src/utils.ts',
      'src/deep/nested/file.ts',
      'README.md',
      'src/utils.test.ts',
      'public/logo.png',
    ]);
  });

  it('is independent of input order', () => {
    const files = [file('src/a.ts'), file('package.json'), file('README.md'), file('index.ts')];
    const reversed = [...files].reverse();

    expect(findImportantFiles(files)).toEqual(findImportantFiles(reversed));
  });

  it('caps the result at 20 files', () => {
    const files = Array.from({ length: 25 }, (_, index) =>
      file(`src/f${String(index).padStart(2, '0')}.ts`),
    );

    const important = findImportantFiles(files);

    expect(important).toHaveLength(20);
    expect(important[0]).toBe('src/f00.ts');
    expect(important[19]).toBe('src/f19.ts');
  });

  it('returns an empty list for no files', () => {
    expect(findImportantFiles([])).toEqual([]);
  });

  it('breaks depth ties even past depth 20', () => {
    const deep25 = `${'d/'.repeat(25)}aaa.ts`;
    const depth21 = `${'d/'.repeat(21)}zzz.ts`;
    expect(findImportantFiles([file(deep25), file(depth21)])).toEqual([depth21, deep25]);
  });
});

describe('buildFileTree', () => {
  const files: SnapshotFile[] = [
    { path: 'README.md', size: 10, isBinary: false, contentTruncated: false },
    { path: 'package.json', size: 20, isBinary: false, contentTruncated: false },
    { path: 'src/index.ts', size: 30, isBinary: false, contentTruncated: false },
    { path: 'src/utils.ts', size: 40, isBinary: false, contentTruncated: false },
    { path: 'src/lib/helpers.ts', size: 50, isBinary: false, contentTruncated: true },
    { path: '.github/workflows/ci.yml', size: 5, isBinary: false, contentTruncated: false },
    { path: 'public/logo.png', size: 99, isBinary: true, contentTruncated: false },
  ];

  it('sorts directories first, then files lexicographically by name', () => {
    const tree = buildFileTree(files);

    expect(tree.map((node) => node.name)).toEqual([
      '.github',
      'public',
      'src',
      'README.md',
      'package.json',
    ]);
  });

  it('nests children under their directories', () => {
    const tree = buildFileTree(files);
    const src = tree.find((node) => node.name === 'src');
    const github = tree.find((node) => node.name === '.github');

    expect(src?.type).toBe('directory');
    if (src?.type !== 'directory') throw new Error('expected src directory');
    expect(src.children.map((node) => node.name)).toEqual(['lib', 'index.ts', 'utils.ts']);

    expect(github?.type).toBe('directory');
    if (github?.type !== 'directory') throw new Error('expected .github directory');
    const workflows = github.children[0];
    expect(workflows?.type).toBe('directory');
    if (workflows?.type !== 'directory') throw new Error('expected workflows directory');
    expect(workflows.children.map((node) => node.name)).toEqual(['ci.yml']);
  });

  it('annotates file nodes with size, class, manifest, language, and content flags', () => {
    const tree = buildFileTree(files);

    const packageJson = tree.find((node) => node.name === 'package.json');
    expect(packageJson).toEqual({
      type: 'file',
      name: 'package.json',
      path: 'package.json',
      size: 20,
      fileClass: 'config',
      isManifest: true,
      language: 'JSON',
      isBinary: false,
      contentTruncated: false,
    });

    const readme = tree.find((node) => node.name === 'README.md');
    expect(readme).toMatchObject({ path: 'README.md', fileClass: 'doc', isManifest: false });

    const src = tree.find((node) => node.name === 'src');
    if (src?.type !== 'directory') throw new Error('expected src directory');
    const index = src.children.find((node) => node.name === 'index.ts');
    expect(index).toMatchObject({
      path: 'src/index.ts',
      fileClass: 'entry',
      language: 'TypeScript',
      size: 30,
    });

    const publicNode = tree.find((node) => node.name === 'public');
    if (publicNode?.type !== 'directory') throw new Error('expected public directory');
    const logo = publicNode.children[0];
    expect(logo).toMatchObject({
      path: 'public/logo.png',
      fileClass: 'asset',
      isBinary: true,
      language: null,
    });
  });

  it('marks directory paths and lets child paths accumulate segments', () => {
    const tree = buildFileTree([file('src/lib/helpers.ts')]);
    const src = tree[0] as TreeNode;
    expect(src).toMatchObject({ type: 'directory', name: 'src', path: 'src' });
    if (src.type !== 'directory') throw new Error('expected src directory');
    const lib = src.children[0];
    expect(lib).toMatchObject({ type: 'directory', name: 'lib', path: 'src/lib' });
    if (lib?.type !== 'directory') throw new Error('expected lib directory');
    expect(lib.children[0]).toMatchObject({ type: 'file', path: 'src/lib/helpers.ts' });
  });

  it('does not mutate the input array', () => {
    const input = [file('b.ts'), file('a.ts')];
    const snapshot = [...input];

    buildFileTree(input);

    expect(input).toEqual(snapshot);
  });

  it('returns an empty tree for no files', () => {
    expect(buildFileTree([])).toEqual([]);
  });
});
