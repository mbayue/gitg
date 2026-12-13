import {
  buildSessionName,
  createLuxorClient,
  emitJsonLine,
  ensureLocalSshKeypair,
  execInSession,
  logVm,
  prepareLuxorSshTarget,
  readLuxorState,
  syncRepoInSession,
} from './luxor-common.ts';

const state = readLuxorState();
const snapshotId = process.env.LUXOR_SNAPSHOT_ID?.trim() || state.snapshotId;
if (!snapshotId) {
  throw new Error(
    'Missing Luxor snapshotId in scripts/orca-vm/luxor-state.json. Run `bun scripts/orca-vm/luxor-base-snapshot.ts` first.',
  );
}

const projectRoot = process.env.LUXOR_PROJECT_ROOT?.trim() || state.projectRoot;
const repoUrl =
  process.env.ORCA_REPO_URL?.trim() || process.env.LUXOR_REPO_URL?.trim() || state.repoUrl;
const repoRef =
  process.env.ORCA_REPO_REF?.trim() ||
  process.env.LUXOR_REPO_REF?.trim() ||
  state.repoRef ||
  'main';
const instanceId = process.env.ORCA_VM_INSTANCE_ID?.trim() || '';
const recipeId = process.env.ORCA_RECIPE_ID?.trim() || 'luxor';

const { publicKey } = ensureLocalSshKeypair();
const sandbox = createLuxorClient();

try {
  logVm(
    `Creating Luxor sandbox from snapshot ${snapshotId} (${state.cpuCores} vCPU / ${state.memoryMb} MiB)...`,
  );
  const session = await sandbox.create({
    name: buildSessionName(instanceId),
    snapshotId,
    cpuCores: state.cpuCores,
    memoryMb: state.memoryMb,
    diskSizeGb: state.diskSizeGb,
    maxDurationMs: state.maxDurationMs,
    allowOutbound: true,
    ...(state.secretPolicy ? { secretPolicies: [state.secretPolicy] } : {}),
    sshAuthorizedKeys: [publicKey],
    env: {
      GH_TOKEN: 'secrets://GH_TOKEN',
      TOKENHARBOR_API_KEY: 'secrets://TOKENHARBOR_API_KEY',
    },
    tags: ['orca', 'gitg'],
    metadata: {
      orca_instance_id: instanceId,
      orca_recipe_id: recipeId,
    },
  });

  try {
    logVm(`Syncing ${repoRef} into ${projectRoot} on ${session.id}...`);
    await syncRepoInSession(session, projectRoot, repoUrl, repoRef);
    await execInSession(
      session,
      'pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1 || service postgresql start',
      30_000,
      'root',
    );
    const result = await prepareLuxorSshTarget(sandbox, session.id, projectRoot);
    session.release();
    emitJsonLine(result);
  } catch (err) {
    await session.closeIfOpen();
    throw err;
  }
} finally {
  sandbox.close();
}
