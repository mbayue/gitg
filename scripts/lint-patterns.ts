/**
 * Repository-specific pattern checks that Biome cannot express.
 *
 *   bun run lint:patterns
 *
 * Each rule names the files it scans, the forbidden pattern, the files allowed
 * to use it, and the fix to apply.
 */

interface PatternRule {
  readonly name: string;
  readonly glob: string;
  readonly pattern: RegExp;
  readonly allow: ReadonlySet<string>;
  readonly fix: string;
}

const RULES: readonly PatternRule[] = [
  {
    name: 'vary-append-only',
    glob: 'server/**/*.ts',
    pattern:
      /headers(?:\.vary|\[\s*['"]vary['"]\s*\])\s*=(?!=)|^\s*['"]?vary['"]?\s*:\s*(?!appendVaryValue\(|string\b)[A-Za-z_'"`]/i,
    allow: new Set(['server/lib/http/vary.ts']),
    fix: 'append through appendVary/appendVaryValue in server/lib/http/vary.ts so the CORS Origin value survives',
  },
  {
    name: 'tailwind-size-token-is-color',
    glob: 'src/**/*.tsx',
    pattern: /text-\[var\(--text-(?:sm|body|display)\)\]/,
    allow: new Set<string>(),
    fix: 'Tailwind reads text-[var(--x)] as a color, so the size never applies; use text-sm, text-body or text-display',
  },
  {
    name: 'spa-internal-anchor',
    glob: 'src/**/*.tsx',
    pattern: /(?<![\w-])href=["'{`]*\/(?!\/)/,
    allow: new Set<string>(),
    fix: 'an in-app <a href="/..."> reloads the SPA, and drops the in-memory token; use Link from @tanstack/react-router',
  },
  {
    name: 'no-tab-in-source',
    glob: '**/*.{ts,tsx}',
    pattern: /\t/,
    // Both hold tabs inside template strings on purpose (heredoc and tar fixtures).
    allow: new Set([
      'scripts/orca-vm/luxor-base-snapshot.ts',
      'server/modules/repositories/lib/mock-client.ts',
    ]),
    fix: 'Biome indents with spaces, so a literal tab usually means a PowerShell edit turned a backtick escape (`t) into a tab; restore the original text with a targeted edit tool, or write \\t inside strings',
  },
  {
    name: 'no-transition-all',
    glob: 'src/**/*.{ts,tsx}',
    pattern: /\btransition-all\b/,
    allow: new Set<string>(),
    fix: 'animate explicit properties (e.g. transition-[background-color,border-color,transform]) instead of transition-all',
  },
  {
    name: 'no-text-xs',
    glob: 'src/**/*.{ts,tsx}',
    pattern: /\btext-xs\b/,
    allow: new Set<string>(),
    fix: 'use text-sm (13px) or larger; never render < 13px text in the UI',
  },
  {
    name: 'no-sub-13px-css',
    glob: 'src/styles/**/*.css',
    pattern: /\bfont(?:-size)?\s*:\s*(?:[^;{}]*\s)?(?:[0-9]|1[0-2])(?:\.\d+)?px\b/,
    allow: new Set<string>(),
    fix: 'use var(--text-sm) (13px) or larger; never render < 13px text in CSS',
  },
  {
    name: 'styled-scroll-container',
    glob: 'src/**/*.tsx',
    pattern: /^(?!.*\bwb-scroll\b).*\boverflow(?:-y)?-auto\b/,
    allow: new Set<string>(),
    fix: 'add the shared wb-scroll class so scrollbars match the thin translucent style of the site',
  },
  {
    name: 'e2e-no-timed-release',
    glob: 'e2e/**/*.e2e.ts',
    pattern: /\bsetTimeout\(\s*\w+\s*,/,
    allow: new Set<string>(),
    fix: 'a timer that is long enough here expires early on a slower CI runner; hold the request with Promise.withResolvers() and resolve it in the test',
  },
];

/** Third-party and build output trees that no rule scans. */
const SKIPPED_ROOTS = ['node_modules/', 'dist/'];

let failures = 0;

for (const rule of RULES) {
  for await (const path of new Bun.Glob(rule.glob).scan({ cwd: '.' })) {
    const normalized = path.replaceAll('\\', '/');
    if (SKIPPED_ROOTS.some((root) => normalized.startsWith(root))) continue;
    if (rule.allow.has(normalized) || normalized.includes('/tests/')) continue;
    const lines = (await Bun.file(normalized).text()).split('\n');
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) {
        failures += 1;
        process.stderr.write(
          `${normalized}:${index + 1} [${rule.name}] ${line.trim()}\n  fix: ${rule.fix}\n`,
        );
      }
    });
  }
}

if (failures > 0) {
  process.stderr.write(`lint:patterns found ${failures} violation(s)\n`);
  process.exit(1);
}
process.stdout.write('lint:patterns: no violations\n');
