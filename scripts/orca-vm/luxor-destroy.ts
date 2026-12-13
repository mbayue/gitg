import {
  cleanupLocalSessionKey,
  createLuxorClient,
  logVm,
  readStdinPayload,
  resolveSessionIdFromPayload,
} from './luxor-common.ts';

const sandbox = createLuxorClient();
let sessionId = '';

try {
  const payload = await readStdinPayload();
  sessionId = await resolveSessionIdFromPayload(sandbox, payload);
  const session = await sandbox.get(sessionId);
  logVm(`Terminating Luxor session ${session.id}...`);
  await session.close();
} finally {
  if (sessionId) {
    cleanupLocalSessionKey(sessionId);
  }
  sandbox.close();
}
