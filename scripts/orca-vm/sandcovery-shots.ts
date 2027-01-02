/**
 * Capture desktop (1440x900) and mobile (390x844) day/night screenshots on an
 * ephemeral Sandcovery EC2 sandbox against the offline `mock/gitg` fixture:
 *
 *   bun scripts/orca-vm/sandcovery-shots.ts --route home=/ --slug ec2/2x4
 *   bun scripts/orca-vm/sandcovery-shots.ts \
 *     --route edited='/mock/gitg/commit/<sha>/graph?compare=<base>&node=src/App.tsx' \
 *     --wait '.cm-line.code-new' --slug ec2/2x4
 *
 * Commit first: the sandbox receives the committed branch as a git bundle, so
 * nothing is pushed. PNGs are downloaded directly via the Sandcovery API into
 * `--out` or `$TEMP/gitg-sandcovery-shots/<stamp>/`, and the sandbox is always
 * destroyed.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readShotArgs, type ShotTarget } from './sandcovery-args.ts';
import {
  buildSandboxEnv,
  bundleCurrentBranch,
  createSandcoveryClient,
  destroySandboxWithCost,
  execInSandbox,
  logSandcovery,
  POSTGRES_ENSURE_SCRIPT,
  quoteBashSingle,
  readSandcoveryState,
} from './sandcovery-common.ts';

const SANDBOX_TTL_SECONDS = 1200;
const CAPTURE_TIMEOUT_SECONDS = 480;
const E2E_PORT = 4173;
const VIEW_NAMES = ['desktop-light', 'desktop-dark', 'mobile-light', 'mobile-dark'] as const;

function buildCaptureScript(
  routes: readonly ShotTarget[],
  waitFor: string | undefined,
  fullPage: boolean,
): string {
  return `import { chromium, devices } from '@playwright/test';

const BASE = 'http://127.0.0.1:${E2E_PORT}';
const ROUTES = ${JSON.stringify(routes)};
const WAIT_FOR = ${JSON.stringify(waitFor ?? null)};
const FULL_PAGE = ${JSON.stringify(fullPage)};
const DESKTOP = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };
const MOBILE = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };
const VIEWS = [
  ['desktop-light', { ...DESKTOP, colorScheme: 'light' }],
  ['desktop-dark', { ...DESKTOP, colorScheme: 'dark' }],
  ['mobile-light', { ...MOBILE, colorScheme: 'light' }],
  ['mobile-dark', { ...MOBILE, colorScheme: 'dark' }],
];

const startRes = await fetch(BASE + '/api/v1/repositories/mock/gitg/analyze', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({}),
});
if (!startRes.ok) {
  throw new Error('Analyze start failed: HTTP ' + startRes.status);
}
const { data } = await startRes.json();
if (data.status !== 'completed') {
  let done = false;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    const pollRes = await fetch(BASE + '/api/v1/analyses/' + data.analysisId);
    if (!pollRes.ok) throw new Error('Analyze poll failed: HTTP ' + pollRes.status);
    const poll = await pollRes.json();
    if (poll.data.status === 'completed') {
      done = true;
      break;
    }
    if (poll.data.status === 'failed' || poll.data.status === 'cancelled') {
      throw new Error('Analyze ended with status: ' + poll.data.status);
    }
  }
  if (!done) throw new Error('Timed out waiting for mock/gitg analysis to complete.');
}

const browser = await chromium.launch({ args: ['--disable-accelerated-2d-canvas'] });
try {
  for (const [viewName, contextOptions] of VIEWS) {
    const context = await browser.newContext(contextOptions);
    try {
      const page = await context.newPage();
      for (const route of ROUTES) {
        await page.goto(BASE + route.path, { waitUntil: 'networkidle' });
        if (WAIT_FOR !== null) {
          await page.locator(WAIT_FOR).first().waitFor({ state: 'visible', timeout: 15_000 });
        }
        await page.screenshot({
          path: '/tmp/shots/' + viewName + '-' + route.name + '.png',
          fullPage: FULL_PAGE,
        });
      }
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
`;
}

const { routes, waitFor, out, slug: slugOverride, fullPage } = readShotArgs(process.argv.slice(2));
const state = readSandcoveryState();
if (!state.snapshotId) {
  throw new Error(
    'No Sandcovery snapshotId in scripts/orca-vm/sandcovery-state.json. Run `bun scripts/orca-vm/sandcovery-base-snapshot.ts` first.',
  );
}

const slug = slugOverride ?? state.slug;
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
const outDir = out
  ? resolve(out)
  : join(process.env.TEMP ?? tmpdir(), 'gitg-sandcovery-shots', stamp);
const bundlePath = join(tmpdir(), `gitg-sandcovery-shots-${stamp}.bundle`);

try {
  const { branch } = bundleCurrentBranch(bundlePath);
  const qRoot = quoteBashSingle(state.projectRoot);
  const qRefspec = quoteBashSingle(`${branch}:verify-branch`);
  const ENV = buildSandboxEnv(state.projectRoot, [`export E2E_PORT="${E2E_PORT}"`]);

  const client = createSandcoveryClient();
  logSandcovery(`Booting ${slug} from snapshot ${state.snapshotId}...`);
  const sandbox = await client.sandboxes.create({
    slug,
    snapshot_id: state.snapshotId,
    ttl_seconds: SANDBOX_TTL_SECONDS,
    docker: true,
  });
  logSandcovery(`Sandbox running: ${sandbox.id} (${sandbox.slug})`);

  try {
    const bundleBytes = new Uint8Array(await Bun.file(bundlePath).arrayBuffer());
    await client.sandboxes.writeFile(sandbox.id, '/tmp/branch.bundle', bundleBytes);
    const captureSource = buildCaptureScript(routes, waitFor, fullPage);
    await client.sandboxes.writeFile(
      sandbox.id,
      '/tmp/capture-shots.mjs',
      new TextEncoder().encode(captureSource),
    );

    logSandcovery(`Building and capturing ${routes.length} route(s) across 4 views...`);
    await execInSandbox(
      client,
      sandbox.id,
      `set -euo pipefail
${POSTGRES_ENSURE_SCRIPT}
${ENV}
git fetch /tmp/branch.bundle ${qRefspec}
git checkout -f verify-branch
git clean -fd
bun install --frozen-lockfile
bun run db:migrate
bun run build
mkdir -p /tmp/shots
bun e2e/server.ts > /tmp/server.log 2>&1 &
SPID=$!
trap 'kill $SPID 2>/dev/null || true' EXIT
READY=0
for i in $(seq 1 60); do
  if curl -sf http://127.0.0.1:${E2E_PORT}/api/v1/health >/dev/null; then
    READY=1
    break
  fi
  sleep 0.25
done
if [ "$READY" -ne 1 ]; then
  cat /tmp/server.log >&2
  exit 1
fi
NODE_PATH=${qRoot}/node_modules bun /tmp/capture-shots.mjs`,
      CAPTURE_TIMEOUT_SECONDS,
    );

    mkdirSync(outDir, { recursive: true });
    const saved: string[] = [];
    for (const viewName of VIEW_NAMES) {
      for (const route of routes) {
        const fileName = `${viewName}-${route.name}.png`;
        const pngBytes = await client.sandboxes.readFile(sandbox.id, `/tmp/shots/${fileName}`);
        const dest = join(outDir, fileName);
        await Bun.write(dest, pngBytes);
        saved.push(dest);
      }
    }
    logSandcovery(`Saved ${saved.length} screenshot(s) to ${outDir}`);
    for (const file of saved) {
      process.stdout.write(`${file}\n`);
    }
  } finally {
    await destroySandboxWithCost(client, sandbox.id, slug);
  }
} finally {
  rmSync(bundlePath, { force: true });
}
