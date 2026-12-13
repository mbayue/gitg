import {
  createLuxorClient,
  emitJsonLine,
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

  const result = await prepareLuxorSshTarget(sandbox, session.id, projectRoot);
  session.release();
  emitJsonLine(result);
} finally {
  sandbox.close();
}
