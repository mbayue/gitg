import {
  createLuxorClient,
  logVm,
  readStdinPayload,
  resolveSessionIdFromPayload,
} from './luxor-common.ts';

const sandbox = createLuxorClient();

try {
  const payload = await readStdinPayload();
  const sessionId = await resolveSessionIdFromPayload(sandbox, payload);
  const session = await sandbox.get(sessionId);

  if (session.state === 'RUNNING') {
    logVm(`Pausing Luxor session ${session.id}...`);
    await session.pause();
  } else {
    logVm(`Luxor session ${session.id} is already in state ${session.state}.`);
  }
  session.release();
} finally {
  sandbox.close();
}
