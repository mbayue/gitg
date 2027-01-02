import { describe, expect, it } from 'bun:test';

const css = await Bun.file(new URL('../../../styles/tokens.css', import.meta.url)).text();

/** The `--bloom-*` tokens of one theme block. */
function tokensOf(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`Missing token block for ${selector}`);
  const end = css.indexOf('\n}', start);
  if (end === -1) throw new Error(`Unterminated token block for ${selector}`);
  const block = css.slice(start, end);
  return new Map(
    [...block.matchAll(/--bloom-([a-z-]+): (#[0-9a-f]{6});/gi)].map((match) => [
      match[1] ?? '',
      match[2] ?? '',
    ]),
  );
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string | undefined, b: string | undefined): number {
  if (a === undefined || b === undefined) return 0;
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

const code = await Bun.file(new URL('../../../styles/code.css', import.meta.url)).text();

/** The sheet under a changed line, with as much of the sign's colour as `code.css` mixes in. */
function tinted(tokens: Map<string, string>, line: string, color: string): string {
  const share = new RegExp(
    `\\.code-holder \\.${line} \\{\\s*background: color-mix\\(in srgb, var\\(--bloom-${color}\\) (\\d+)%`,
  ).exec(code)?.[1];
  const [tint, sheet] = [tokens.get(color), tokens.get('sheet')];
  if (share === undefined || tint === undefined || sheet === undefined) {
    throw new Error(`Missing the background of .${line}`);
  }
  return [1, 3, 5].reduce((hex, at) => {
    const [a, b] = [tint, sheet].map((value) => Number.parseInt(value.slice(at, at + 2), 16));
    const mixed = ((a ?? 0) * Number(share) + (b ?? 0) * (100 - Number(share))) / 100;
    return hex + Math.round(mixed).toString(16).padStart(2, '0');
  }, '#');
}

describe.each([
  ['day', ':root'],
  ['night', '[data-theme="dark"]'],
])('the %s palette', (_name, selector) => {
  const tokens = tokensOf(selector);

  it('keeps text readable (WCAG AA)', () => {
    for (const [text, paper] of [
      ['ink', 'bg'],
      ['ink', 'sheet'],
      ['pop-ink', 'pop'],
      ['ink', 'mark'],
      ['code-word', 'sheet'],
      ['code-word', 'mark'],
      ['code-text', 'sheet'],
      ['code-text', 'mark'],
      ['code-note', 'sheet'],
      ['code-note', 'mark'],
    ] as const) {
      expect(contrast(tokens.get(text), tokens.get(paper))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps code and signs readable on new and old lines', () => {
    const added = tinted(tokens, 'code-new', 'out');
    for (const text of ['ink', 'code-word', 'code-text', 'code-note']) {
      expect(contrast(tokens.get(text), added)).toBeGreaterThanOrEqual(4.5);
    }
    const old = tinted(tokens, 'code-old', 'fallen');
    expect(contrast(tokens.get('ink'), old)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the import lines, seeds and fallen petals visible on the page', () => {
    for (const line of ['in', 'out', 'seed', 'fallen']) {
      expect(contrast(tokens.get(line), tokens.get('bg'))).toBeGreaterThanOrEqual(3);
    }
  });
});
