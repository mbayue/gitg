import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sandcovery } from '@sandcovery/sdk';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const SANDCOVERY_STATE_PATH = resolve(SCRIPT_DIR, 'sandcovery-state.json');
export const SANDCOVERY_STATE_EXAMPLE_PATH = resolve(SCRIPT_DIR, 'sandcovery-state.example.json');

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

export function logSandcovery(message: string): void {
  process.stderr.write(`[sandcovery] ${message}\n`);
}

export function emitJsonLine(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

export function quoteBashSingle(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function readSandcoveryState(): SandcoveryState {
  const sourcePath = existsSync(SANDCOVERY_STATE_PATH)
    ? SANDCOVERY_STATE_PATH
    : SANDCOVERY_STATE_EXAMPLE_PATH;
  if (!existsSync(sourcePath)) return { ...DEFAULT_STATE };
  const raw = JSON.parse(readFileSync(sourcePath, 'utf8')) as Partial<SandcoveryState>;
  return {
    baseName: raw.baseName?.trim() || DEFAULT_STATE.baseName,
    slug: raw.slug?.trim() || DEFAULT_STATE.slug,
    snapshotId: raw.snapshotId?.trim() || DEFAULT_STATE.snapshotId,
    projectRoot: raw.projectRoot?.trim() || DEFAULT_STATE.projectRoot,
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
