/**
 * Verify the current committed branch on an ephemeral Sandcovery EC2 sandbox
 * instead of this laptop:
 *
 *   bun scripts/orca-vm/sandcovery-verify.ts            # bun run check + full e2e
 *   bun scripts/orca-vm/sandcovery-verify.ts --check    # bun run check only
 *   bun scripts/orca-vm/sandcovery-verify.ts --spec e2e/bloom.e2e.ts
 *                                                       # one e2e file, every project
 *   bun scripts/orca-vm/sandcovery-verify.ts --spec server/app.test.ts
 *                                                       # one `bun test` file
 *   bun scripts/orca-vm/sandcovery-verify.ts --spec server/app.test.ts --old HEAD~1
 *                                                       # that file as it is now, on older code
 *
 * Commit first: the sandbox receives the committed branch as a git bundle, so
 * nothing is pushed. It runs `bun run check` and `bun run test:e2e` (built once
 * then run per Playwright project over `execStream` so long runs stay live) on
 * the prepared EC2 snapshot (Docker pgvector, Bun, Chromium), downloads
 * the logs, `test-results.tgz` and whatever the tests wrote for review
 * (`changed-files.tgz`, `m5-final-shots/`) to
 * `$TEMP/gitg-sandcovery-verify/<stamp>/`, destroys the sandbox and exits
 * non-zero when a step failed, or when `--spec` ran no test at all. With `--old`
 * it is the other way round: zero only when a test ran on the older code and failed.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Sandcovery } from '@sandcovery/sdk';
import { countTestsRun, projectSummary, readOldRun, readVerifyArgs } from './sandcovery-args.ts';
import {
  createSandcoveryClient,
  execInSandbox,
  logSandcovery,
  POSTGRES_ENSURE_SCRIPT,
  quoteBashSingle,
  readSandcoveryState,
} from './sandcovery-common.ts';

const CHECK_TIMEOUT_SECONDS = 600;
const BUILD_TIMEOUT_SECONDS = 300;
const E2E_PROJECT_TIMEOUT_SECONDS = 900;
const PLAYWRIGHT_PROJECTS = ['desktop', 'mobile', 'desktop-dark', 'mobile-dark'] as const;
// Sum worst-case step budgets (300s setup + 600s check + 300s build + 4*900s e2e + 120s pack)
// with headroom, staying within the verifier key's 7200s max_ttl_seconds.
const SANDBOX_TTL_SECONDS = 5400;

function git(args: string[]): string {
  const res = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return new TextDecoder().decode(res.stdout).trim();
}

const {
  run,
  spec,
  old,
  slug: slugOverride,
} = readVerifyArgs(
  process.argv.slice(2),
  (path) => path !== '' && git(['ls-tree', '--name-only', 'HEAD', '--', path]) === path,
);

// Only the history of this branch is sent, so the older commit has to be part of it.
const oldCommit =
  old === undefined ? null : git(['rev-parse', '--verify', '--end-of-options', `${old}^{commit}`]);
if (oldCommit !== null && git(['merge-base', oldCommit, 'HEAD']) !== oldCommit) {
  throw new Error(`--old ${old} is not part of the history of this branch.`);
}

if (oldCommit !== null && oldCommit === git(['rev-parse', 'HEAD'])) {
  throw new Error('--old needs a commit before the fix, not the one that is checked out.');
}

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
const workDir = join(process.env.TEMP ?? '/tmp', 'gitg-sandcovery-verify', stamp);
mkdirSync(workDir, { recursive: true });
const bundlePath = join(workDir, 'branch.bundle');
git(['bundle', 'create', bundlePath, branch]);
logSandcovery(`Bundled ${branch} at ${git(['rev-parse', '--short', 'HEAD'])}`);

const qRoot = quoteBashSingle(state.projectRoot);
const qRefspec = quoteBashSingle(`${branch}:verify-branch`);
const ENV = `export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"
export DATABASE_URL="postgres://gitg:gitg@localhost:5432/gitg"
export TEST_DATABASE_URL="postgresql://gitg:gitg@localhost:5432/gitg_test"
export POSTGRES_PORT="5432"
cd ${qRoot}`;

const checkoutOld =
  oldCommit === null || spec === undefined
    ? ''
    : `git checkout -f --detach ${oldCommit}\ngit checkout verify-branch -- ${quoteBashSingle(spec)}\n`;

const exits: Record<string, string> = {};
const browserResults: string[] = [];
let testOutput = '';

async function streamStep(
  client: Sandcovery,
  sandboxId: string,
  label: string,
  command: string,
  timeoutSeconds: number,
): Promise<void> {
  let output = '';
  try {
    let exitCode: number | null = null;
    for await (const event of client.sandboxes.execStream(sandboxId, {
      command,
      timeout_seconds: timeoutSeconds,
    })) {
      if (event.type === 'stdout') {
        process.stdout.write(event.data);
        output += event.data;
      }
      if (event.type === 'stderr') process.stderr.write(event.data);
      else if (event.type === 'exit') exitCode = event.exit_code;
      else if (event.type === 'error') throw new Error(`${event.provider}: ${event.message}`);
    }
    testOutput += output;
    exits[label] = exitCode === null ? 'unknown' : String(exitCode);
  } catch (err) {
    exits[label] = `error: ${(err as Error).message}`;
  }
  if (label.startsWith('e2e:')) {
    browserResults.push(`${label}: ${projectSummary(output, exits[label] ?? 'unknown')}`);
  }
}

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
  try {
    try {
      logSandcovery('Uploading git bundle...');
      const bundleBytes = new Uint8Array(await Bun.file(bundlePath).arrayBuffer());
      await client.sandboxes.writeFile(sandbox.id, '/tmp/branch.bundle', bundleBytes);

      logSandcovery('Starting Postgres, checking out branch, and migrating...');
      await execInSandbox(
        client,
        sandbox.id,
        `set -euo pipefail
${POSTGRES_ENSURE_SCRIPT}
${ENV}
git fetch /tmp/branch.bundle ${qRefspec}
git checkout -f verify-branch
git clean -fd
${checkoutOld}git log -1 --oneline
bun install --frozen-lockfile
bun run db:migrate`,
        300,
      );

      if (run === 'all' || run === 'check') {
        logSandcovery('bun run check...');
        await streamStep(
          client,
          sandbox.id,
          'check',
          `${ENV}\nset -o pipefail\nbun run check 2>&1 | tee /tmp/check.log`,
          CHECK_TIMEOUT_SECONDS,
        );
      }

      if (run === 'bun-file' && spec !== undefined) {
        logSandcovery(`bun test ${spec}...`);
        await streamStep(
          client,
          sandbox.id,
          'test',
          `${ENV}\nset -o pipefail\nbun test ${quoteBashSingle(`./${spec}`)} 2>&1 | tee /tmp/check.log`,
          CHECK_TIMEOUT_SECONDS,
        );
      }

      if (run === 'all' || run === 'e2e-file') {
        logSandcovery('bun run build...');
        await execInSandbox(
          client,
          sandbox.id,
          `${ENV}\nbun run build > /tmp/e2e.log 2>&1`,
          BUILD_TIMEOUT_SECONDS,
        );
        // The dark projects leave most files out; the count of tests run says whether any project ran it.
        const specArgs = spec === undefined ? '' : ` ${quoteBashSingle(spec)} --pass-with-no-tests`;
        for (const project of PLAYWRIGHT_PROJECTS) {
          logSandcovery(`bunx playwright test --project=${project}...`);
          await streamStep(
            client,
            sandbox.id,
            `e2e:${project}`,
            `${ENV}\nset -o pipefail\necho "=== project: ${project} ===" >> /tmp/e2e.log\nbunx playwright test${specArgs} --project=${project} --output test-results/${project} --reporter=line 2>&1 | tee -a /tmp/e2e.log`,
            E2E_PROJECT_TIMEOUT_SECONDS,
          );
        }
      }
    } finally {
      try {
        await execInSandbox(
          client,
          sandbox.id,
          `set -uo pipefail
mkdir -p /tmp/out
cp -r /tmp/check.log /tmp/e2e.log /tmp/m5-final-shots /tmp/out/ 2>/dev/null || true
cd ${qRoot} && if [ -d test-results ]; then tar -czf /tmp/out/test-results.tgz test-results; fi
if [ -n "$(git ls-files -mo --exclude-standard)" ]; then git ls-files -mo --exclude-standard -z | tar --null -czf /tmp/out/changed-files.tgz -T -; fi
tar -czf /tmp/sandcovery-out.tgz -C /tmp/out .`,
          120,
        );
        const outBytes = await client.sandboxes.readFile(sandbox.id, '/tmp/sandcovery-out.tgz');
        const tgzPath = join(workDir, 'out.tgz');
        await Bun.write(tgzPath, outBytes);
        const untar = Bun.spawnSync(['tar', '-xzf', tgzPath, '-C', workDir], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        rmSync(tgzPath, { force: true });
        if (untar.exitCode === 0) {
          logSandcovery(`Logs saved to ${workDir}`);
        } else {
          logSandcovery(`Log extraction failed: ${new TextDecoder().decode(untar.stderr)}`);
        }
      } catch (err) {
        logSandcovery(`Warning: failed to collect logs: ${(err as Error).message}`);
      }
    }
  } finally {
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
} finally {
  rmSync(bundlePath, { force: true });
}

for (const result of browserResults) logSandcovery(result);
if (oldCommit !== null) {
  const result = readOldRun(testOutput, Object.values(exits));
  logSandcovery(`On the old code ${oldCommit.slice(0, 7)}: ${result} ${JSON.stringify(exits)}`);
  process.exit(result === 'failed as expected' ? 0 : 1);
}
if (spec !== undefined && countTestsRun(testOutput) === 0) exits.tests = 'none ran';
logSandcovery(`Result: ${JSON.stringify(exits)}`);
const failed = Object.values(exits).some((code) => code !== '0');
process.exit(failed || Object.keys(exits).length === 0 ? 1 : 0);
