import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  LuxorSandbox,
  type SandboxWarning,
  type Session,
  stderrText,
  stdoutText,
  WorkspaceClient,
} from '@luxorai/sandbox';

export interface LuxorState {
  workspaceId: string;
  baseName: string;
  snapshotId: string;
  cpuCores: number;
  memoryMb: number;
  diskSizeGb: number;
  maxDurationMs: number;
  repoUrl: string;
  repoRef: string;
  projectRoot: string;
  sshUser: string;
  secretPolicy: string;
}

export interface SshRecipeResult {
  schemaVersion: 1;
  connection: {
    type: 'ssh';
    projectRoot: string;
    target: {
      label: string;
      host: string;
      port: number;
      username: string;
      identityFile: string;
      identitiesOnly: true;
      proxyCommand?: string;
    };
  };
}

export const STATE_PATH = join(import.meta.dir, 'luxor-state.json');
export const LUXOR_SSH_DIR = join(homedir(), '.config', 'luxor', 'ssh');

const DEFAULT_STATE: LuxorState = {
  workspaceId: '',
  baseName: 'gitg-base',
  snapshotId: '',
  cpuCores: 4,
  memoryMb: 8192,
  diskSizeGb: 20,
  maxDurationMs: 7_200_000,
  repoUrl: 'https://github.com/mbayue/gitg.git',
  repoRef: 'main',
  projectRoot: '/home/tenki/gitg',
  sshUser: 'tenki',
  secretPolicy: 'gitg-proxy',
};

/** Check whether a value is a non-null plain object record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Mask tokens and credentials before any log line reaches stderr. */
export function redactSecrets(text: string): string {
  return text
    .replaceAll(/\b(?:lx|tk)_[A-Za-z0-9_-]+/g, 'lx_<REDACTED>')
    .replaceAll(/\bibk_[A-Za-z0-9_-]+/g, 'ibk_<REDACTED>')
    .replaceAll(/\bgithub_pat_[A-Za-z0-9_]+/g, 'github_pat_<REDACTED>')
    .replaceAll(/\bgh[pousr]_[A-Za-z0-9_]+/g, 'gh_<REDACTED>')
    .replaceAll(/Authorization\s*:\s*(?:Bearer|Basic)\s+\S+/gi, 'Authorization: <REDACTED>')
    .replaceAll(/x-access-token:[^@\s]+/gi, 'x-access-token:<REDACTED>');
}

/** Write diagnostic logs only to stderr so stdout stays strictly JSON-only. */
export function logVm(message: string): void {
  process.stderr.write(`[luxor] ${redactSecrets(message)}\n`);
}

/** Emit exactly one compact JSON line to stdout. */
export function emitJsonLine(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** Read local gitignored Luxor state merged with safe defaults. */
export function readLuxorState(): LuxorState {
  if (!existsSync(STATE_PATH)) {
    return { ...DEFAULT_STATE };
  }
  const raw = readFileSync(STATE_PATH, 'utf8').trim();
  if (!raw) {
    return { ...DEFAULT_STATE };
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    return { ...DEFAULT_STATE };
  }
  return {
    workspaceId:
      typeof parsed.workspaceId === 'string' ? parsed.workspaceId : DEFAULT_STATE.workspaceId,
    baseName:
      typeof parsed.baseName === 'string' && parsed.baseName
        ? parsed.baseName
        : DEFAULT_STATE.baseName,
    snapshotId:
      typeof parsed.snapshotId === 'string' ? parsed.snapshotId : DEFAULT_STATE.snapshotId,
    cpuCores:
      typeof parsed.cpuCores === 'number' && parsed.cpuCores > 0
        ? parsed.cpuCores
        : DEFAULT_STATE.cpuCores,
    memoryMb:
      typeof parsed.memoryMb === 'number' && parsed.memoryMb > 0
        ? parsed.memoryMb
        : DEFAULT_STATE.memoryMb,
    diskSizeGb:
      typeof parsed.diskSizeGb === 'number' && parsed.diskSizeGb >= 5
        ? parsed.diskSizeGb
        : DEFAULT_STATE.diskSizeGb,
    maxDurationMs:
      typeof parsed.maxDurationMs === 'number' && parsed.maxDurationMs > 0
        ? parsed.maxDurationMs
        : DEFAULT_STATE.maxDurationMs,
    repoUrl:
      typeof parsed.repoUrl === 'string' && parsed.repoUrl ? parsed.repoUrl : DEFAULT_STATE.repoUrl,
    repoRef:
      typeof parsed.repoRef === 'string' && parsed.repoRef ? parsed.repoRef : DEFAULT_STATE.repoRef,
    projectRoot:
      typeof parsed.projectRoot === 'string' && parsed.projectRoot
        ? parsed.projectRoot
        : DEFAULT_STATE.projectRoot,
    sshUser:
      typeof parsed.sshUser === 'string' && parsed.sshUser ? parsed.sshUser : DEFAULT_STATE.sshUser,
    secretPolicy:
      typeof parsed.secretPolicy === 'string' && parsed.secretPolicy
        ? parsed.secretPolicy
        : DEFAULT_STATE.secretPolicy,
  };
}

/** Merge non-secret wiring fields into local gitignored luxor-state.json. */
export function writeLuxorState(patch: Partial<LuxorState>): LuxorState {
  const next: LuxorState = { ...readLuxorState(), ...patch };
  writeFileSync(STATE_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

/** Read an env var from the current process or Windows User registry without logging it. */
export function readEnvOrWindowsUser(name: string): string {
  const fromProcess = process.env[name]?.trim();
  if (fromProcess) {
    return fromProcess;
  }
  if (process.platform !== 'win32') {
    return '';
  }
  const res = Bun.spawnSync(['reg', 'query', 'HKCU\\Environment', '/v', name], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (res.exitCode !== 0) {
    return '';
  }
  const output = new TextDecoder().decode(res.stdout);
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^\\s*${escaped}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)$`, 'im').exec(output);
  return match?.[1]?.trim() ?? '';
}

/** Resolve Luxor API key from LUXOR_* or TENKI_* env vars without logging it. */
export function resolveLuxorToken(): string {
  const names = ['LUXOR_AUTH_TOKEN', 'LUXOR_API_KEY', 'TENKI_AUTH_TOKEN', 'TENKI_API_KEY'];
  for (const name of names) {
    const trimmed = readEnvOrWindowsUser(name);
    if (trimmed) {
      return trimmed;
    }
  }
  throw new Error('Missing LUXOR_API_KEY or LUXOR_AUTH_TOKEN environment variable (lx_...).');
}

/** Create a LuxorSandbox SDK client with warnings routed to stderr instead of console. */
export function createLuxorClient(): LuxorSandbox {
  return new LuxorSandbox({
    authToken: resolveLuxorToken(),
    warningHandler: (warning: SandboxWarning) => {
      logVm(`warning [${warning.code}]: ${warning.message}`);
    },
  });
}

/** Create a WorkspaceClient scoped to the workspace API key or explicit workspaceId. */
export function createWorkspaceClient(workspaceId?: string): WorkspaceClient {
  return new WorkspaceClient({
    authToken: resolveLuxorToken(),
    ...(workspaceId ? { workspaceId } : {}),
  });
}

/** Read optional JSON payload piped to stdin by Orca lifecycle hooks. */
export async function readStdinPayload(): Promise<Record<string, unknown> | null> {
  if (process.stdin.isTTY) {
    return null;
  }
  const raw = (await Bun.stdin.text()).trim();
  if (!raw) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : null;
}

/** Build a DNS-safe sandbox session name tied to an Orca VM instance id. */
export function buildSessionName(instanceId?: string): string {
  const raw = (instanceId ?? '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  const suffix = raw ? raw.slice(0, 36) : String(Date.now());
  return `orca-luxor-${suffix}`.slice(0, 48);
}

/** Extract Luxor session id from a synthetic `luxor-<id>` SSH hostname. */
export function parseSessionIdFromHost(host: string | undefined): string {
  if (!host) {
    return '';
  }
  return host.startsWith('luxor-') ? host.slice('luxor-'.length) : '';
}

function extractSessionIdFromPrefixed(value: unknown, prefix: string): string {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : '';
}

const SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;

/** Reject a Luxor session id that could escape LUXOR_SSH_DIR when joined into a path. */
export function assertSafeSessionId(sessionId: string): string {
  if (!SAFE_SESSION_ID.test(sessionId)) {
    throw new Error('Luxor session id contains characters outside [A-Za-z0-9_-].');
  }
  return sessionId;
}

function extractTargetFromPayload(payload: Record<string, unknown> | null): {
  sessionId: string;
  projectRoot: string;
} {
  if (!payload || !isRecord(payload.recipeResult) || !isRecord(payload.recipeResult.connection)) {
    return { sessionId: '', projectRoot: '' };
  }
  const conn = payload.recipeResult.connection;
  const projectRoot = typeof conn.projectRoot === 'string' ? conn.projectRoot.trim() : '';
  const target = isRecord(conn.target) ? conn.target : null;
  if (!target) {
    return { sessionId: '', projectRoot };
  }
  const sessionId =
    extractSessionIdFromPrefixed(target.label, 'luxor-') ||
    extractSessionIdFromPrefixed(target.username, 'session:') ||
    extractSessionIdFromPrefixed(target.host, 'luxor-');
  return { sessionId: sessionId ? assertSafeSessionId(sessionId) : '', projectRoot };
}

/** Extract optional projectRoot passed inside an Orca lifecycle payload. */
export function resolveProjectRootFromPayload(
  payload: Record<string, unknown> | null,
  fallback: string,
): string {
  const { projectRoot } = extractTargetFromPayload(payload);
  return projectRoot || fallback;
}

/** Resolve Luxor sessionId from recipeResult host or fallback Orca instanceId lookup. */
export async function resolveSessionIdFromPayload(
  sandbox: LuxorSandbox,
  payload: Record<string, unknown> | null,
): Promise<string> {
  const { sessionId } = extractTargetFromPayload(payload);
  if (sessionId) {
    return sessionId;
  }
  const instanceId =
    payload && typeof payload.instanceId === 'string' ? payload.instanceId.trim() : '';
  if (!instanceId) {
    throw new Error('Missing Luxor session id and Orca instanceId in lifecycle payload.');
  }
  const expectedName = buildSessionName(instanceId);
  const sessions = await sandbox.list({ includeTerminated: true });
  const match = sessions.find(
    (session) => session.metadata.orca_instance_id === instanceId || session.name === expectedName,
  );
  if (!match) {
    throw new Error(`No Luxor session found matching Orca instanceId '${instanceId}'.`);
  }
  return assertSafeSessionId(match.id);
}

function applyPrivateKeyAcl(keyPath: string): void {
  if (process.platform !== 'win32') {
    chmodSync(keyPath, 0o600);
    return;
  }
  const username = process.env.USERNAME?.trim() || userInfo().username;
  const res = Bun.spawnSync(
    ['icacls', keyPath, '/inheritance:r', '/grant:r', `${username}:(R,W)`],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  if (res.exitCode !== 0) {
    const errText = new TextDecoder().decode(res.stderr).trim();
    throw new Error(`Failed setting ACL on SSH private key '${keyPath}': ${errText}`);
  }
}

/** Ensure reusable ed25519 keypair exists under ~/.config/luxor/ssh with strict permissions. */
export function ensureLocalSshKeypair(): { privateKeyPath: string; publicKey: string } {
  mkdirSync(LUXOR_SSH_DIR, { recursive: true });
  const privateKeyPath = join(LUXOR_SSH_DIR, 'id_ed25519');
  const publicKeyPath = `${privateKeyPath}.pub`;

  if (!existsSync(privateKeyPath) || !existsSync(publicKeyPath)) {
    const res = Bun.spawnSync(
      ['ssh-keygen', '-t', 'ed25519', '-N', '', '-C', 'orca-luxor', '-f', privateKeyPath],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (res.exitCode !== 0) {
      const errText = new TextDecoder().decode(res.stderr).trim();
      throw new Error(`ssh-keygen failed (${res.exitCode}): ${errText}`);
    }
    logVm(`Generated Luxor SSH identity keypair at ${privateKeyPath}.`);
  }

  applyPrivateKeyAcl(privateKeyPath);
  const publicKey = readFileSync(publicKeyPath, 'utf8').trim();
  if (!publicKey) {
    throw new Error(`Luxor SSH public key at '${publicKeyPath}' is empty.`);
  }
  return { privateKeyPath, publicKey };
}

const LUXOR_CA_HOST_PATTERNS = ['*.sb.luxor.sh', '*.sb.tenki.sh'];

/** True for an `@cert-authority` line whose host list covers a Luxor sandbox pattern. */
function isLuxorCertAuthorityLine(line: string): boolean {
  const fields = line.trim().split(/\s+/);
  const hosts = fields[1];
  if (fields[0] !== '@cert-authority' || !hosts) {
    return false;
  }
  if (hosts.startsWith('luxor-')) {
    return true;
  }
  return hosts
    .split(',')
    .map((pattern) => pattern.replace(/^\[(.+)\]:\d+$/, '$1'))
    .some((pattern) => LUXOR_CA_HOST_PATTERNS.includes(pattern));
}

/**
 * Write Luxor's CA authority entry for `*.sb.luxor.sh` / `*.sb.tenki.sh` into ~/.ssh/known_hosts,
 * removing any older Luxor CA line so a rotated CA key stops being trusted.
 */
export function syncLuxorKnownHosts(caPub: string): void {
  const trimmedCa = caPub.trim();
  if (!trimmedCa) {
    throw new Error('Luxor returned an empty SSH CA public key.');
  }
  const entry = `@cert-authority *.sb.luxor.sh,[*.sb.luxor.sh]:2222,*.sb.tenki.sh,[*.sb.tenki.sh]:2222 ${trimmedCa}`;
  const userSshDir = join(homedir(), '.ssh');
  mkdirSync(userSshDir, { recursive: true });
  const destPath = join(userSshDir, 'known_hosts');
  const existingLines = existsSync(destPath)
    ? readFileSync(destPath, 'utf8')
        .split(/\r?\n/)
        .filter((line, idx, all) => idx < all.length - 1 || line.length > 0)
    : [];
  const keptLines = existingLines.filter(
    (line) => line.trim() === entry || !isLuxorCertAuthorityLine(line),
  );
  const hasEntry = keptLines.some((line) => line.trim() === entry);
  if (hasEntry && keptLines.length === existingLines.length) {
    return;
  }
  const nextLines = hasEntry ? keptLines : [...keptLines, entry];
  writeFileSync(destPath, `${nextLines.join('\n')}\n`, 'utf8');
  logVm(`Synced trusted Luxor SSH CA authority entry into ${destPath}.`);
}

/** Query Luxor for the active healthy SSH gateway host and TCP port for a session. */
export async function discoverLuxorSshGateway(
  sessionId: string,
): Promise<{ host: string; tcpPort: number }> {
  const baseUrl = (
    readEnvOrWindowsUser('LUXOR_API_ENDPOINT') ||
    readEnvOrWindowsUser('LUXOR_API_URL') ||
    'https://api.luxor.ai'
  ).replace(/\/+$/, '');
  const res = await fetch(
    `${baseUrl}/tenki.sandbox.v1.SSHGatewayClientService/ListActiveSSHGateways`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resolveLuxorToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ session_id: sessionId }),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed querying active Luxor SSH gateways (HTTP ${res.status}).`);
  }
  const body: unknown = await res.json();
  const gateways = isRecord(body) && Array.isArray(body.gateways) ? body.gateways : [];
  for (const item of gateways) {
    if (!isRecord(item) || item.healthy === false) {
      continue;
    }
    const bridge = typeof item.wsBridgeEndpoint === 'string' ? item.wsBridgeEndpoint.trim() : '';
    const pubEndpoint = typeof item.publicEndpoint === 'string' ? item.publicEndpoint.trim() : '';
    let host = '';
    if (bridge) {
      try {
        host = new URL(bridge).hostname;
      } catch {
        host = '';
      }
    }
    if (!host && pubEndpoint) {
      host = pubEndpoint.split(':')[0]?.trim() ?? '';
    }
    if (!host) {
      continue;
    }
    const portStr = pubEndpoint.includes(':') ? (pubEndpoint.split(':').pop() ?? '') : '';
    const parsedPort = Number.parseInt(portStr, 10);
    const tcpPort = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 2222;
    return { host, tcpPort };
  }
  throw new Error(`No healthy Luxor SSH gateway found for session '${sessionId}'.`);
}

/** Mint a short-lived OpenSSH cert for a Luxor session and return Orca's Direct TCP SSH recipe result. */
export async function prepareLuxorSshTarget(
  sandbox: LuxorSandbox,
  sessionId: string,
  projectRoot: string,
): Promise<SshRecipeResult> {
  const { privateKeyPath, publicKey } = ensureLocalSshKeypair();
  assertSafeSessionId(sessionId);
  const [cert, gateway] = await Promise.all([
    sandbox.issueSandboxSSHCert(sessionId, publicKey),
    discoverLuxorSshGateway(sessionId),
  ]);

  const sessionKeyPath = join(LUXOR_SSH_DIR, sessionId);
  copyFileSync(privateKeyPath, sessionKeyPath);
  applyPrivateKeyAcl(sessionKeyPath);
  writeFileSync(`${sessionKeyPath}-cert.pub`, `${cert.sshCert.trim()}\n`, 'utf8');

  if (cert.pinHostKey && cert.caPub) {
    syncLuxorKnownHosts(cert.caPub);
  }

  return {
    schemaVersion: 1,
    connection: {
      type: 'ssh',
      projectRoot,
      target: {
        label: `luxor-${sessionId}`,
        host: gateway.host,
        port: gateway.tcpPort,
        username: `session:${sessionId}`,
        identityFile: sessionKeyPath,
        identitiesOnly: true,
      },
    },
  };
}

/** Best-effort removal of per-session temporary key and cert files on destroy. */
export function cleanupLocalSessionKey(sessionId: string): void {
  const basePath = join(LUXOR_SSH_DIR, assertSafeSessionId(sessionId));
  for (const path of [basePath, `${basePath}-cert.pub`]) {
    try {
      rmSync(path, { force: true });
    } catch {
      // Ignore cleanup errors for already-removed session keys.
    }
  }
}

/** Safely shell-single-quote a string for POSIX bash inside the sandbox. */
export function quoteBashSingle(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Execute a bash -lc command inside a Luxor session and log non-empty output to stderr. */
export async function execInSession(
  session: Session,
  script: string,
  timeoutMs = 120_000,
  user?: string,
): Promise<string> {
  const res = await session.exec(['bash', '-lc', script], {
    timeoutMs,
    ...(user ? { user } : {}),
  });
  const out = stdoutText(res).trim();
  const err = stderrText(res).trim();
  if (out) {
    logVm(out);
  }
  if (err) {
    logVm(err);
  }
  if (res.exitCode !== 0) {
    throw new Error(`Remote command failed with status ${res.status} (exit ${res.exitCode}).`);
  }
  return out;
}

/** Clone or update the target repository inside a Luxor session using proxy Git auth. */
export async function syncRepoInSession(
  session: Session,
  projectRoot: string,
  repoUrl: string,
  repoRef: string,
): Promise<void> {
  const qRoot = quoteBashSingle(projectRoot);
  const qUrl = quoteBashSingle(repoUrl);
  const qRef = quoteBashSingle(repoRef);

  const script = `set -euo pipefail
export GIT_TERMINAL_PROMPT=0
project_root=${qRoot}
repo_url=${qUrl}
repo_ref=${qRef}
if [ ! -d "$project_root/.git" ]; then
  mkdir -p "$(dirname "$project_root")"
  git clone "$repo_url" "$project_root"
fi
if ! git -C "$project_root" fetch origin "$repo_ref"; then
  echo "Remote ref '$repo_ref' not found on origin; falling back to origin HEAD." >&2
  git -C "$project_root" fetch origin HEAD
fi
git -C "$project_root" checkout -B "$repo_ref" FETCH_HEAD`;

  await execInSession(session, script, 180_000);
}
