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
 * nothing is pushed. PNGs are downloaded to `--out` or
 * `$TEMP/gitg-sandcovery-shots/<stamp>/`, and the sandbox is always destroyed.
 */
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readShotArgs, type ShotTarget } from './sandcovery-args.ts';
import {
  createSandcoveryClient,
  execInSandbox,
  logSandcovery,
  POSTGRES_ENSURE_SCRIPT,
  quoteBashSingle,
  readSandcoveryState,
} from './sandcovery-common.ts';

const SANDBOX_TTL_SECONDS = 1200;
const CAPTURE_TIMEOUT_SECONDS = 480;
const E2E_PORT = 4173;

function git(args: string[]): string {
  const res = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return new TextDecoder().decode(res.stdout).trim();
}

function buildCaptureScript(
  routes: readonly ShotTarget[],
  waitFor: string | undefined,
  fullPage: boolean,
): string {
  return `import { chromium } from '@playwright/test';

const BASE = 'http://127.0.0.1:${E2E_PORT}';
const ROUTES = ${JSON.stringify(routes)};
const WAIT_FOR = ${JSON.stringify(waitFor ?? null)};
const FULL_PAGE = ${JSON.stringify(fullPage)};
const VIEWS = [
  ['desktop-light', { viewport: { width: 1440, height: 900 }, colorScheme: 'light' }],
  ['desktop-dark', { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' }],
  ['mobile-light', { viewport: { width: 390, height: 844 }, colorScheme: 'light' }],
  ['mobile-dark', { viewport: { width: 390, height: 844 }, colorScheme: 'dark' }],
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
  for (let i = 0; i < 120; i += 1) {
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
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
if (git(['status', '--porcelain']).length > 0) {
  logSandcovery(
    'Warning: uncommitted changes are not sent to the sandbox; only the committed branch is.',
  );
}

const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
const outDir = out
  ? resolve(out)
  : join(process.env.TEMP ?? '/tmp', 'gitg-sandcovery-shots', stamp);
mkdirSync(outDir, { recursive: true });
const bundlePath = join(outDir, 'branch.bundle');
git(['bundle', 'create', bundlePath, branch]);
logSandcovery(`Bundled ${branch} at ${git(['rev-parse', '--short', 'HEAD'])}`);

const qRoot = quoteBashSingle(state.projectRoot);
const qRefspec = quoteBashSingle(`${branch}:verify-branch`);
const ENV = `export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"
export DATABASE_URL="postgres://gitg:gitg@localhost:5432/gitg"
export TEST_DATABASE_URL="postgresql://gitg:gitg@localhost:5432/gitg_test"
export POSTGRES_PORT="5432"
export E2E_PORT="${E2E_PORT}"
cd ${qRoot}`;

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
NODE_PATH=${qRoot}/node_modules bun /tmp/capture-shots.mjs
tar -czf /tmp/shots.tgz -C /tmp/shots .`,
    CAPTURE_TIMEOUT_SECONDS,
  );

  const bytes = await client.sandboxes.readFile(sandbox.id, '/tmp/shots.tgz');
  const tgzPath = join(outDir, 'shots.tgz');
  await Bun.write(tgzPath, bytes);
  const untar = Bun.spawnSync(['tar', '-xzf', tgzPath, '-C', outDir], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  rmSync(tgzPath, { force: true });
  if (untar.exitCode !== 0) {
    throw new Error(`Screenshot extraction failed: ${new TextDecoder().decode(untar.stderr)}`);
  }

  const files = readdirSync(outDir)
    .filter((file) => file.endsWith('.png'))
    .sort();
  logSandcovery(`Saved ${files.length} screenshot(s) to ${outDir}`);
  for (const file of files) {
    process.stdout.write(`${join(outDir, file)}\n`);
  }
} finally {
  rmSync(bundlePath, { force: true });
  try {
    const latest = await client.sandboxes.get(sandbox.id);
    const usd = (latest.cost.estimated_micro_usd / 1_000_000).toFixed(4);
    logSandcovery(`Estimated cost: $${usd} (${latest.slug ?? slug})`);
  } catch {
    // Cost lookup is best effort.
  }
  logSandcovery(`Destroying sandbox ${sandbox.id}...`);
  await client.sandboxes.destroy(sandbox.id).catch((err: unknown) => {
    logSandcovery(`Warning: failed to destroy ${sandbox.id}: ${(err as Error).message}`);
  });
}
