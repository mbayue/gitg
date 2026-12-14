import {
  createSandcoveryClient,
  emitJsonLine,
  execInSandbox,
  logSandcovery,
  quoteBashSingle,
  readSandcoveryState,
  writeSandcoveryState,
} from './sandcovery-common.ts';

const BUN_VERSION = 'bun-v1.4.5';
const REPO_URL = 'https://github.com/mbayue/gitg.git';
const BUILDER_TTL_SECONDS = 2400;
const SNAPSHOT_TIMEOUT_MS = 15 * 60_000;

const state = readSandcoveryState();
const oldSnapshotId = state.snapshotId;
const client = createSandcoveryClient();

logSandcovery(`Creating builder sandbox (${state.slug}, docker: true)...`);
const sandbox = await client.sandboxes.create({
  slug: state.slug,
  ttl_seconds: BUILDER_TTL_SECONDS,
  docker: true,
});
logSandcovery(`Builder running: ${sandbox.id} (${sandbox.slug})`);

try {
  const qRoot = quoteBashSingle(state.projectRoot);
  const qRepo = quoteBashSingle(REPO_URL);

  logSandcovery('Installing OS dependencies (git, unzip, Chromium libs) and Bun 1.4.5...');
  await execInSandbox(
    client,
    sandbox.id,
    `set -euo pipefail
dnf install -y -q git unzip nss nspr atk at-spi2-atk cups-libs libdrm libXcomposite libXdamage libXfixes libXrandr mesa-libgbm pango alsa-lib libxkbcommon libXScrnSaver mesa-dri-drivers mesa-libEGL mesa-libGL
dnf install -y -q liberation-fonts >/dev/null 2>&1 || true

case "$(uname -m)" in
  x86_64) bun_asset="bun-linux-x64" ;;
  aarch64) bun_asset="bun-linux-aarch64" ;;
  *) echo "Unsupported arch: $(uname -m)" >&2; exit 1 ;;
esac
bun_base="https://github.com/oven-sh/bun/releases/download/${BUN_VERSION}"
bun_tmp="$(mktemp -d)"
curl -fsSL "$bun_base/$bun_asset.zip" -o "$bun_tmp/$bun_asset.zip"
curl -fsSL "$bun_base/SHASUMS256.txt" -o "$bun_tmp/SHASUMS256.txt"
(cd "$bun_tmp" && grep -E "  $bun_asset\\.zip$" SHASUMS256.txt | sha256sum -c -)
unzip -q "$bun_tmp/$bun_asset.zip" -d "$bun_tmp"
install -m 0755 "$bun_tmp/$bun_asset/bun" /usr/local/bin/bun
rm -rf "$bun_tmp"
ln -sf /usr/local/bin/bun /usr/local/bin/bunx
bun --version
bunx --version`,
    600,
  );

  logSandcovery('Pulling pgvector/pgvector:pg17 and initializing gitg + gitg_test databases...');
  await execInSandbox(
    client,
    sandbox.id,
    `set -euo pipefail
docker pull -q pgvector/pgvector:pg17
docker rm -f gitg-postgres >/dev/null 2>&1 || true
docker run -d --name gitg-postgres -p 5432:5432 -e POSTGRES_USER=gitg -e POSTGRES_PASSWORD=gitg -e POSTGRES_DB=gitg pgvector/pgvector:pg17 >/dev/null
for i in $(seq 1 30); do
  if docker exec gitg-postgres pg_isready -U gitg -d gitg >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg -c "CREATE EXTENSION IF NOT EXISTS vector;"
docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg -c "CREATE DATABASE gitg_test OWNER gitg;"
docker exec gitg-postgres psql -v ON_ERROR_STOP=1 -U gitg -d gitg_test -c "CREATE EXTENSION IF NOT EXISTS vector;"
docker stop gitg-postgres >/dev/null`,
    600,
  );

  logSandcovery(
    'Cloning repository, installing dependencies, and verifying Playwright Chromium + WebGL...',
  );
  await execInSandbox(
    client,
    sandbox.id,
    `set -euo pipefail
rm -rf ${qRoot}
git clone --depth=1 ${qRepo} ${qRoot}
cd ${qRoot}
bun install --frozen-lockfile
bunx playwright install chromium
bun -e "import { chromium } from 'playwright'; const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }); const p = await b.newPage(); const gl = await p.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl'))); await b.close(); if (!gl) throw new Error('WebGL unavailable'); console.log('PLAYWRIGHT_WEBGL_OK');"`,
    600,
  );

  logSandcovery(`Taking EC2 AMI snapshot of ${sandbox.id}...`);
  const created = await client.sandboxes.snapshot(sandbox.id);
  logSandcovery(`Snapshot created: ${created.id} (waiting for status=ready)...`);

  const deadline = Date.now() + SNAPSHOT_TIMEOUT_MS;
  let status = created.status;
  while (status !== 'ready') {
    if (Date.now() > deadline) {
      throw new Error(`Snapshot ${created.id} did not become ready within 15 minutes.`);
    }
    await Bun.sleep(10_000);
    const current = await client.sandboxes.getSnapshot(created.id);
    status = current.status;
  }

  const nextState = writeSandcoveryState({ snapshotId: created.id });
  logSandcovery(`Snapshot ready: ${created.id}`);

  if (oldSnapshotId && oldSnapshotId !== created.id) {
    logSandcovery(`Deleting previous snapshot ${oldSnapshotId}...`);
    await client.sandboxes.deleteSnapshot(oldSnapshotId).catch((err: unknown) => {
      logSandcovery(
        `Warning: failed to delete old snapshot ${oldSnapshotId}: ${(err as Error).message}`,
      );
    });
  }

  emitJsonLine(nextState);
} finally {
  logSandcovery(`Destroying builder ${sandbox.id}...`);
  await client.sandboxes.destroy(sandbox.id).catch((err: unknown) => {
    logSandcovery(`Warning: failed to destroy ${sandbox.id}: ${(err as Error).message}`);
  });
}
