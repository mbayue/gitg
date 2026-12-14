import type { SecretRequestRule, WorkspaceSecret, WorkspaceSecretPolicy } from '@luxorai/sandbox';
import {
  createLuxorClient,
  createWorkspaceClient,
  emitJsonLine,
  logVm,
  readEnvOrWindowsUser,
  readLuxorState,
  writeLuxorState,
} from './luxor-common.ts';

function readGhAuthToken(): string {
  const res = Bun.spawnSync(['gh', 'auth', 'token'], { stdout: 'pipe', stderr: 'pipe' });
  const token = new TextDecoder().decode(res.stdout).trim();
  if (res.exitCode !== 0 || !token) {
    const err = new TextDecoder().decode(res.stderr).trim();
    throw new Error(`Failed reading gh auth token (${res.exitCode}): ${err}`);
  }
  return token;
}

function readTokenHarborKey(): string {
  const value = readEnvOrWindowsUser('TOKENHARBOR_API_KEY');
  if (!value) {
    throw new Error('Missing TOKENHARBOR_API_KEY environment variable.');
  }
  return value;
}

async function upsertWorkspaceSecret(
  workspace: ReturnType<typeof createWorkspaceClient>,
  name: string,
  secretText: string,
  description: string,
): Promise<WorkspaceSecret> {
  const bytes = new TextEncoder().encode(secretText);
  try {
    const existingList = await workspace.secrets.list({ pageSize: 100 });
    const existing = existingList.secrets.find((item) => item.name === name && !item.deletedAt);
    if (existing) {
      logVm(`Updating workspace secret ${name}...`);
      return await workspace.secrets.update(existing.id, {
        expectedRevision: existing.revision,
        value: bytes,
        description,
      });
    }
    logVm(`Creating workspace secret ${name}...`);
    return await workspace.secrets.create(name, bytes, { description });
  } finally {
    bytes.fill(0);
  }
}

async function upsertSecretPolicy(
  workspace: ReturnType<typeof createWorkspaceClient>,
  policyName: string,
  rules: SecretRequestRule[],
): Promise<WorkspaceSecretPolicy> {
  const existingList = await workspace.secrets.policies.list({ pageSize: 100 });
  const existing = existingList.policies.find(
    (item) => item.name === policyName && !item.deletedAt,
  );
  if (existing) {
    logVm(`Updating workspace secret policy ${policyName}...`);
    return await workspace.secrets.policies.update(existing.id, rules, {
      expectedRevision: existing.revision,
    });
  }
  logVm(`Creating workspace secret policy ${policyName}...`);
  return await workspace.secrets.policies.create(policyName, rules);
}

const state = readLuxorState();
const sandbox = createLuxorClient();

try {
  const identity = await sandbox.whoAmI();
  const usage = await sandbox.getUsage();
  const workspaceId =
    process.env.LUXOR_WORKSPACE_ID?.trim() || state.workspaceId || identity.workspaces[0]?.id || '';

  if (workspaceId && workspaceId !== state.workspaceId) {
    writeLuxorState({ workspaceId });
  }

  const ghToken = readGhAuthToken();
  const ghGitBasic = Buffer.from(`x-access-token:${ghToken}`, 'utf8').toString('base64');
  const tokenHarborKey = readTokenHarborKey();

  const workspace = createWorkspaceClient(workspaceId || undefined);
  try {
    const ghSecret = await upsertWorkspaceSecret(
      workspace,
      'GH_TOKEN',
      ghToken,
      'GitHub API token for mbayue/gitg',
    );
    const gitBasicSecret = await upsertWorkspaceSecret(
      workspace,
      'GH_GIT_BASIC',
      ghGitBasic,
      'Base64 Basic Git credential for mbayue/gitg',
    );
    const thSecret = await upsertWorkspaceSecret(
      workspace,
      'TOKENHARBOR_API_KEY',
      tokenHarborKey,
      'Token Harbor API key for omp',
    );

    // Luxor rules match `pathPrefix` only (no exact-path form), so every prefix
    // ends at a path segment boundary to keep sibling repos (`mbayue/gitg2`) out.
    const rules: SecretRequestRule[] = [
      {
        // Git smart HTTP for the `.git` clone URL (`state.repoUrl`):
        // GET `/info/refs`, POST `/git-upload-pack` and `/git-receive-pack`.
        // This credential can push, force-push and delete refs; ref protection
        // relies on GitHub branch rules for `main`, not on this policy.
        origin: 'https://github.com',
        methods: ['GET', 'POST'],
        pathPrefix: '/mbayue/gitg.git/',
        header: 'Authorization',
        secrets: ['GH_GIT_BASIC'],
      },
      {
        // API reads for this repo only.
        origin: 'https://api.github.com',
        methods: ['GET', 'HEAD'],
        pathPrefix: '/repos/mbayue/gitg/',
        header: 'Authorization',
        secrets: ['GH_TOKEN'],
      },
      {
        // Issue and issue-comment creation (`/issues`, `/issues/{n}/comments`).
        // Prefix matching also admits other POSTs under `/issues/` (labels).
        origin: 'https://api.github.com',
        methods: ['POST'],
        pathPrefix: '/repos/mbayue/gitg/issues',
        header: 'Authorization',
        secrets: ['GH_TOKEN'],
      },
      {
        // PR creation and PR review comments (`/pulls`, `/pulls/{n}/comments`).
        // Prefix matching also admits other POSTs under `/pulls/` (reviews).
        origin: 'https://api.github.com',
        methods: ['POST'],
        pathPrefix: '/repos/mbayue/gitg/pulls',
        header: 'Authorization',
        secrets: ['GH_TOKEN'],
      },
      // Not credentialed on the API: PUT/PATCH/DELETE (merge, settings, ref
      // deletion) and every POST outside `/issues` and `/pulls` (for example
      // workflow dispatches).
      {
        origin: 'https://tokenharbor.ai',
        methods: ['GET', 'POST'],
        pathPrefix: '/v1/',
        header: 'Authorization',
        secrets: ['TOKENHARBOR_API_KEY'],
      },
    ];

    const policy = await upsertSecretPolicy(workspace, state.secretPolicy, rules);

    emitJsonLine({
      workspaceId,
      usage,
      secrets: [ghSecret, gitBasicSecret, thSecret].map((item) => ({
        id: item.id,
        name: item.name,
        activeVersion: item.activeVersion,
        revision: item.revision,
      })),
      policy: {
        id: policy.id,
        name: policy.name,
        revision: policy.revision,
        rulesCount: policy.rules.length,
      },
    });
  } finally {
    await workspace.close();
  }
} finally {
  sandbox.close();
}
