import { describe, expect, it } from 'bun:test';
import { compareLines } from '@/modules/code/line-changes';

const text = (...lines: string[]): string => `${lines.join('\n')}\n`;

describe('compareLines', () => {
  it('names the new lines by their number and keeps the words of the old ones', () => {
    const before = text('one', 'two', 'three', 'four', 'five');
    expect(compareLines(before, text('one', 'TWO', '2b', 'three', 'five', 'six'))).toEqual([
      { at: 2, added: 2, removed: ['two'] },
      { at: 5, added: 0, removed: ['four'] },
      { at: 6, added: 1, removed: [] },
    ]);
  });

  it('agrees with what `git diff` said about a file of this repository', () => {
    // `git diff --unified=0` between two lists of imports: @@ -2 +1,0 @@ and @@ -4,0 +4,2 @@.
    const before = text("import a from 'a';", "import b from 'b';", '', 'run(a);');
    const after = text("import a from 'a';", '', 'run(a);', '', 'stop();');
    expect(compareLines(before, after)).toEqual([
      { at: 2, added: 0, removed: ["import b from 'b';"] },
      { at: 4, added: 2, removed: [] },
    ]);
  });

  it('keeps empty old lines, and changes at both ends', () => {
    expect(compareLines(text('', 'a', 'b', ''), text('a', 'b'))).toEqual([
      { at: 1, added: 0, removed: [''] },
      { at: 3, added: 0, removed: [''] },
    ]);
    expect(compareLines('', text('a', 'b'))).toEqual([{ at: 1, added: 2, removed: [] }]);
    expect(compareLines(text('a', 'b'), '')).toEqual([{ at: 1, added: 0, removed: ['a', 'b'] }]);
  });

  it('does not mark a line that only ends in another kind of line break', () => {
    expect(compareLines('a\r\nb\rc\r\n', 'a\nb\nc\n')).toEqual([]);
    expect(compareLines('a\r\nb\r\n', 'a\nB\n')).toEqual([{ at: 2, added: 1, removed: ['b'] }]);
  });

  it('gives up on two long files that have nearly nothing in common', () => {
    const shuffled = (seed: number): string => {
      let next = seed;
      return Array.from({ length: 12_000 }, () => {
        next = (next * 1_103_515_245 + 12_345) % 2_147_483_648;
        return `line ${Math.floor(next / 256) % 50}`;
      }).join('\n');
    };
    expect(compareLines(shuffled(1), shuffled(2))).toBeNull();
  });

  it('falls back for very large additions and deletions within the byte limit', () => {
    const many = '\n'.repeat(200_000);
    expect(compareLines(many, '')).toBeNull();
    expect(compareLines('', many)).toBeNull();
  });
});
