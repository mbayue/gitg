/**
 * Verify the current branch on an ephemeral Luxor VM instead of this laptop:
 *
 *   bun scripts/orca-vm/luxor-verify.ts            # bun run check + full e2e
 *   bun scripts/orca-vm/luxor-verify.ts --check    # bun run check only
 *
 * Commit first: the VM receives the committed branch as a git bundle, so
 * nothing is pushed. It runs `bun run check` and `bun run test:e2e` on the
 * prepared snapshot (Postgres, Bun, Chromium), downloads `check.log`,
 * `e2e.log` and, when Playwright failed, `test-results.tgz` (extract it with
 * `tar -xzf`) to `$TEMP/gitg-luxor-verify/<stamp>/`, closes the session and
 * exits non-zero when a step failed.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupLocalSessionKey,
  createLuxorClient,
  ensureLocalSshKeypair,
  execInSession,
  logVm,
  prepareLuxorSshTarget,
  quoteBashSingle,
  readLuxorState,
} from './luxor-common.ts';

const CHECK_ONLY = process.argv.includes('--check');
const CHECK_TIMEOUT_MS = 10 * 60_000;
const E2E_TIMEOUT_MS = 30 * 60_000;
const SESSION_MAX_MS = 60 * 60_000;

function git(args: string[]): string {
  const res = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return new TextDecoder().decode(res.stdout).trim();
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
if (git(['status', '--porcelain']).length > 0) {
  logVm('Warning: uncommitted changes are not sent to the VM; only the committed branch is.');
}
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
const workDir = join(process.env.TEMP ?? '/tmp', 'gitg-luxor-verify', stamp);
mkdirSync(workDir, { recursive: true });
const bundlePath = join(workDir, 'branch.bundle');
git(['bundle', 'create', bundlePath, branch]);
logVm(`Bundled ${branch} at ${git(['rev-parse', '--short', 'HEAD'])}`);

const state = readLuxorState();
const projectRoot = state.projectRoot;
const qRoot = quoteBashSingle(projectRoot);
const qRefspec = quoteBashSingle(`${branch}:verify-branch`);
const ENV = `export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"
export DATABASE_URL="postgres://gitg:gitg@localhost:5432/gitg"
export TEST_DATABASE_URL="postgres://gitg:gitg@localhost:5432/gitg_test"
export POSTGRES_PORT="5432"
cd ${qRoot}`;

const { publicKey } = ensureLocalSshKeypair();
const sandbox = createLuxorClient();
let sessionId = '';
const exits: Record<string, string> = {};

/** Runs a step whose own exit code is echoed as `<LABEL>_EXIT=<n>`; never throws on test failure. */
async function step(
  session: Parameters<typeof execInSession>[0],
  label: string,
  script: string,
  ms: number,
): Promise<void> {
  try {
    const out = await execInSession(session, script, ms);
    exits[label] = /_EXIT=(\d+)/.exec(out)?.[1] ?? 'unknown';
  } catch (err) {
    exits[label] = `error: ${(err as Error).message}`;
  }
}

try {
  logVm(`Creating Luxor ${state.cpuCores}x${state.memoryMb} session from ${state.snapshotId}...`);
  const session = await sandbox.create({
    name: `gitg-verify-${Date.now().toString(36)}`,
    snapshotId: state.snapshotId,
    cpuCores: state.cpuCores,
    memoryMb: state.memoryMb,
    diskSizeGb: state.diskSizeGb,
    maxDurationMs: SESSION_MAX_MS,
    allowOutbound: true,
    sshAuthorizedKeys: [publicKey],
    tags: ['gitg', 'verify'],
  });
  sessionId = session.id;
  try {
    await execInSession(
      session,
      'pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1 || service postgresql start',
      30_000,
      'root',
    );
    const target = (await prepareLuxorSshTarget(sandbox, session.id, projectRoot)).connection
      .target;
    const sshArgs = [
      'ssh',
      '-p',
      String(target.port),
      '-l',
      target.username,
      '-i',
      target.identityFile,
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'StrictHostKeyChecking=accept-new',
      target.host,
    ];
    const upload = Bun.spawnSync([...sshArgs, 'cat > /tmp/branch.bundle'], {
      stdin: Bun.file(bundlePath),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (upload.exitCode !== 0) {
      throw new Error(`Bundle upload failed: ${new TextDecoder().decode(upload.stderr)}`);
    }
    await execInSession(
      session,
      `set -euo pipefail
${ENV}
git fetch /tmp/branch.bundle ${qRefspec}
git checkout -f verify-branch
git clean -fd
git log -1 --oneline
bun install --frozen-lockfile
bun run db:migrate`,
      300_000,
    );

    logVm('bun run check...');
    await step(
      session,
      'check',
      `${ENV}\nbun run check > /tmp/check.log 2>&1; echo "CHECK_EXIT=$?"; grep -E "^ *[0-9]+ (pass|fail)|^Ran |\\(fail\\)" /tmp/check.log | tail -20`,
      CHECK_TIMEOUT_MS,
    );
    if (!CHECK_ONLY) {
      logVm('bun run test:e2e...');
      await step(
        session,
        'e2e',
        `${ENV}\nbun run test:e2e -- --reporter=line > /tmp/e2e.log 2>&1; echo "E2E_EXIT=$?"; grep -E "passed|failed|flaky|skipped|^  [0-9]+\\) " /tmp/e2e.log | tail -40`,
        E2E_TIMEOUT_MS,
      );
    }

    await execInSession(
      session,
      `set -uo pipefail
mkdir -p /tmp/out
cp /tmp/check.log /tmp/e2e.log /tmp/out/ 2>/dev/null || true
cd ${qRoot} && if [ -d test-results ]; then tar -czf /tmp/out/test-results.tgz test-results; fi`,
      120_000,
    );
    const download = Bun.spawnSync([...sshArgs, 'tar -C /tmp/out -cf - .'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (download.exitCode === 0) {
      const tarPath = join(workDir, 'out.tar');
      await Bun.write(tarPath, download.stdout);
      const untar = Bun.spawnSync(['tar', '-xf', tarPath, '-C', workDir], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      rmSync(tarPath, { force: true });
      if (untar.exitCode === 0) {
        logVm(`Logs saved to ${workDir}`);
      } else {
        logVm(`Log extraction failed: ${new TextDecoder().decode(untar.stderr)}`);
      }
    } else {
      logVm(`Log download failed: ${new TextDecoder().decode(download.stderr)}`);
    }
  } finally {
    try {
      const cost = await session.cost();
      logVm(`Session cost: $${cost.totalUsd} (${cost.billedRunningSeconds}s)`);
    } catch {
      // Billing lookup is best effort.
    }
    await session.close();
  }
} finally {
  if (sessionId) cleanupLocalSessionKey(sessionId);
  sandbox.close();
  rmSync(bundlePath, { force: true });
}

logVm(`Result: ${JSON.stringify(exits)}`);
const failed = Object.values(exits).some((code) => code !== '0');
process.exit(failed || Object.keys(exits).length === 0 ? 1 : 0);
