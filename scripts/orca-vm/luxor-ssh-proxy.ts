import { assertSafeSessionId, createLuxorClient, logVm } from './luxor-common.ts';

const rawSessionId = process.argv[2]?.trim();
if (!rawSessionId) {
  logVm('Usage: bun luxor-ssh-proxy.ts <sessionId>');
  process.exit(1);
}
const sessionId = assertSafeSessionId(rawSessionId);

const sandbox = createLuxorClient();
const conn = await sandbox.ssh(sessionId);

let writeQueue: Promise<void> = Promise.resolve();
let closed = false;

const cleanup = (): void => {
  if (closed) {
    return;
  }
  closed = true;
  try {
    conn.close();
  } catch {
    // Ignore close errors during teardown.
  }
  sandbox.close();
};

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});

process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

process.stdin.on('data', (chunk: Buffer | string) => {
  const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
  const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Backpressure: stop reading stdin until this chunk reaches the sandbox, so a
  // slow connection cannot make queued chunks grow without bound.
  process.stdin.pause();
  writeQueue = writeQueue
    .then(async () => {
      if (!closed) {
        await conn.write(view);
      }
      if (!closed) {
        process.stdin.resume();
      }
    })
    .catch((err: unknown) => {
      logVm(`ssh-proxy write failed: ${err instanceof Error ? err.message : String(err)}`);
      cleanup();
    });
});

process.stdin.on('end', () => {
  void writeQueue.finally(() => {
    cleanup();
  });
});

process.stdin.on('error', () => {
  cleanup();
});

process.stdin.resume();

try {
  for (;;) {
    const chunk = await conn.read();
    if (!chunk) {
      break;
    }
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(chunk, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }
} finally {
  cleanup();
}
