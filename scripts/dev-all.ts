/**
 * `bun run dev:all`: the API and the Vite dev server in one terminal.
 *
 * The shell form `bun run dev & bun run dev:web` does not work in Windows
 * PowerShell, where `&` is a reserved token. This script spawns both children
 * with Bun's own process API (no new dependency), forwards their output
 * unchanged, and stops both when either exits or the terminal is interrupted.
 */

import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
/** Both servers inherit the terminal, so nothing here reads their pipes. */
type Child = Bun.Subprocess<'inherit', 'inherit', 'inherit'>;
const children = [start('dev'), start('dev:web')];
let stopping = false;

function start(script: string): Child {
  return Bun.spawn([process.execPath, 'run', script], {
    cwd: repoRoot,
    stdio: ['inherit', 'inherit', 'inherit'],
  });
}

/** Windows watchers spawn their own child, so stop the whole process tree. */
function stop(child: Child): void {
  if (child.killed || child.pid === undefined) return;
  if (process.platform === 'win32') {
    Bun.spawnSync(['taskkill', '/pid', String(child.pid), '/T', '/F'], {
      stdout: 'ignore',
      stderr: 'ignore',
    });
    return;
  }
  child.kill();
}

async function shutdown(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  for (const child of children) stop(child);
  process.exit(code);
}

for (const child of children) {
  void child.exited.then((code) => {
    // One server stopping is a stop for both: never leave an orphan behind.
    void shutdown(stopping ? 0 : (code ?? 0));
  });
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

process.stdout.write(
  `gitg dev: API on http://localhost:${process.env.PORT ?? '3000'}, app on http://localhost:${
    process.env.GITG_WEB_PORT ?? '5173'
  } (proxying /api).\nPress Ctrl+C to stop both.\n`,
);
