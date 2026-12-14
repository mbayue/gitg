import {
  createLuxorClient,
  emitJsonLine,
  execInSession,
  logVm,
  prepareLuxorSshTarget,
  readLuxorState,
  readStdinPayload,
  resolveProjectRootFromPayload,
  resolveSessionIdFromPayload,
} from './luxor-common.ts';

const state = readLuxorState();
const sandbox = createLuxorClient();

try {
  const payload = await readStdinPayload();
  const sessionId = await resolveSessionIdFromPayload(sandbox, payload);
  const projectRoot = resolveProjectRootFromPayload(
    payload,
    process.env.LUXOR_PROJECT_ROOT?.trim() || state.projectRoot,
  );

  const session = await sandbox.get(sessionId);
  if (
    session.state === 'PAUSED' ||
    session.state === 'PAUSING' ||
    session.state === 'USER_SHUTDOWN'
  ) {
    logVm(`Resuming Luxor session ${session.id}...`);
    await session.resume();
  } else {
    logVm(`Luxor session ${session.id} is in state ${session.state}.`);
  }

  // A session restored from USER_SHUTDOWN may boot without PostgreSQL running.
  await execInSession(
    session,
    'pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1 || service postgresql start',
    30_000,
    'root',
  );
  const result = await prepareLuxorSshTarget(sandbox, session.id, projectRoot);
  session.release();
  emitJsonLine(result);
} finally {
  sandbox.close();
}
