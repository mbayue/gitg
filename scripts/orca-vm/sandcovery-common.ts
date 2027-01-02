import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sandcovery } from '@sandcovery/sdk';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const SANDCOVERY_STATE_PATH = resolve(SCRIPT_DIR, 'sandcovery-state.json');

export interface SandcoveryState {
  readonly baseName: string;
  readonly slug: string;
  readonly snapshotId: string;
  readonly projectRoot: string;
}

const DEFAULT_STATE: SandcoveryState = {
  baseName: 'gitg-sandcovery-base',
  slug: 'ec2/4x8',
  snapshotId: '',
  projectRoot: '/root/gitg',
};

/** Starts `gitg-postgres` (creating it if absent) and ensures `gitg_test` + `vector` exist. */
export const POSTGRES_ENSURE_SCRIPT = `docker start gitg-postgres >/dev/null 2>&1 || docker run -d --name gitg-postgres -p 127.0.0.1:5432:5432 -e POSTGRES_USER=gitg -e POSTGRES_PASSWORD=gitg -e POSTGRES_DB=gitg pgvector/pgvector:pg17 >/dev/null
for i in $(seq 1 30); do
  if docker exec gitg-postgres pg_isready -h 127.0.0.1 -U gitg -d gitg >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg -c "CREATE EXTENSION IF NOT EXISTS vector;"
docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg -tc "SELECT 1 FROM pg_database WHERE datname = 'gitg_test';" | grep -qx ' *1' || docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg -c "CREATE DATABASE gitg_test OWNER gitg;"
docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg_test -c "CREATE EXTENSION IF NOT EXISTS vector;"`;

export function logSandcovery(message: string): void {
  process.stderr.write(`[sandcovery] ${message}\n`);
}

export function emitJsonLine(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

export function quoteBashSingle(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function nonEmptyString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

export function readSandcoveryState(): SandcoveryState {
  if (!existsSync(SANDCOVERY_STATE_PATH)) return { ...DEFAULT_STATE };
  const raw = JSON.parse(readFileSync(SANDCOVERY_STATE_PATH, 'utf8')) as Record<string, unknown>;
  return {
    baseName: nonEmptyString(raw.baseName, DEFAULT_STATE.baseName),
    slug: nonEmptyString(raw.slug, DEFAULT_STATE.slug),
    snapshotId:
      typeof raw.snapshotId === 'string' ? raw.snapshotId.trim() : DEFAULT_STATE.snapshotId,
    projectRoot: nonEmptyString(raw.projectRoot, DEFAULT_STATE.projectRoot),
  };
}

export function writeSandcoveryState(patch: Partial<SandcoveryState>): SandcoveryState {
  const current = readSandcoveryState();
  const next: SandcoveryState = {
    baseName: patch.baseName ?? current.baseName,
    slug: patch.slug ?? current.slug,
    snapshotId: patch.snapshotId ?? current.snapshotId,
    projectRoot: patch.projectRoot ?? current.projectRoot,
  };
  writeFileSync(SANDCOVERY_STATE_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export function createSandcoveryClient(): Sandcovery {
  const apiKey = process.env.SANDCOVERY_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'SANDCOVERY_API_KEY is not set. Add a scoped key to .env or export SANDCOVERY_API_KEY before running Sandcovery VM scripts.',
    );
  }
  return new Sandcovery({ apiKey });
}

export function runGit(args: readonly string[]): string {
  const res = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return new TextDecoder().decode(res.stdout).trim();
}

export function buildSandboxEnv(projectRoot: string, extraLines: readonly string[] = []): string {
  return [
    'export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"',
    'export DATABASE_URL="postgres://gitg:gitg@localhost:5432/gitg"',
    'export TEST_DATABASE_URL="postgresql://gitg:gitg@localhost:5432/gitg_test"',
    'export POSTGRES_PORT="5432"',
    ...extraLines,
    `cd ${quoteBashSingle(projectRoot)}`,
  ].join('\n');
}

export function bundleCurrentBranch(bundlePath: string): { readonly branch: string } {
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (runGit(['status', '--porcelain']).length > 0) {
    logSandcovery(
      'Warning: uncommitted changes are not sent to the sandbox; only the committed branch is.',
    );
  }
  runGit(['bundle', 'create', bundlePath, branch]);
  logSandcovery(`Bundled ${branch} at ${runGit(['rev-parse', '--short', 'HEAD'])}`);
  return { branch };
}

export async function destroySandboxWithCost(
  client: Sandcovery,
  sandboxId: string,
  fallbackSlug: string,
): Promise<void> {
  try {
    const latest = await client.sandboxes.get(sandboxId);
    const usd = (latest.cost.estimated_micro_usd / 1_000_000).toFixed(4);
    logSandcovery(`Estimated cost: $${usd} (${latest.slug ?? fallbackSlug})`);
  } catch {
    // Cost lookup is best effort.
  }
  logSandcovery(`Destroying sandbox ${sandboxId}...`);
  await client.sandboxes.destroy(sandboxId).catch((err: unknown) => {
    logSandcovery(`Warning: failed to destroy ${sandboxId}: ${(err as Error).message}`);
  });
}

export async function execInSandbox(
  client: Sandcovery,
  sandboxId: string,
  command: string,
  timeoutSeconds = 300,
): Promise<string> {
  const res = await client.sandboxes.exec(sandboxId, {
    command,
    timeout_seconds: timeoutSeconds,
  });
  if (res.exit_code !== 0) {
    const detail = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n').slice(-2000);
    throw new Error(`Sandbox command failed (exit ${res.exit_code}):\n${detail || '(no output)'}`);
  }
  return res.stdout;
}
