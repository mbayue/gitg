import {
  createLuxorClient,
  emitJsonLine,
  execInSession,
  logVm,
  quoteBashSingle,
  readLuxorState,
  syncRepoInSession,
  writeLuxorState,
} from './luxor-common.ts';

const OMP_VERSION = 'v19.6.0';
const OMP_SHA256_X64 = '7e2a5ce837f9924b7f7f3fbd5f74577fdccf08f97e42876d4481472e27c26d7c';
const OMP_SHA256_ARM64 = 'dbb26b44da4a7ac87ce24fd83df46da4b735a43a9c873782c2fda9b29fb33172';

// Bun is installed from the pinned GitHub release zip, not the bun.sh installer
// script. The zip is checked against the SHASUMS256.txt published in the same
// release, because no pinned checksum for this version was available when this
// was written. That catches a corrupt or swapped download, but not a tampered
// release. Replace it with pinned per-arch SHA-256 constants (as OMP does) when
// the values can be recorded from a trusted machine.
const BUN_VERSION = 'bun-v1.4.5';

// Covers the summed step timeouts (about 38 minutes) with headroom.
const BUILDER_MAX_DURATION_MS = 2_700_000;

const MODELS_YML = `providers:
  tokenharbor:
    baseUrl: https://tokenharbor.ai/v1
    api: openai-completions
    apiKey: TOKENHARBOR_API_KEY
    models:
      - id: "deepseek-v4.1-flash:free"
        name: "DeepSeek V4.1 Flash (Free)"
        contextWindow: 1048576
      - id: "deepseek-v4-flash:free"
        name: "DeepSeek V4 Flash (Free)"
        contextWindow: 1000000
      - id: "mimo-v2.5:free"
        name: "MiMo V2.5 (Free)"
        contextWindow: 1048576
      - id: "mimo-v2.6-flash:free"
        name: "MiMo V2.6 Flash (Free)"
        contextWindow: 1048576
      - id: mimo-v2.5
        name: MiMo V2.5
        contextWindow: 1048576
      - id: mimo-v2.5-pro
        name: MiMo V2.5 Pro
        contextWindow: 1048576
      - id: deepseek-v4-flash
        name: DeepSeek V4 Flash
        contextWindow: 1000000
      - id: glm-5.3-flash
        name: GLM 5.3 Flash
        contextWindow: 1000000
      - id: deepseek-v4.1-flash
        name: DeepSeek V4.1 Flash
        contextWindow: 1048576
      - id: gpt-6-luna
        name: GPT-6 Luna
        contextWindow: 1050000
      - id: gpt-5.6-sol
        name: GPT-5.6 Sol
        contextWindow: 1050000
      - id: gpt-5.6-terra
        name: GPT-5.6 Terra
        contextWindow: 1050000
      - id: gpt-5.6-luna
        name: GPT-5.6 Luna
        contextWindow: 1050000
      - id: qwen3.6-flash
        name: Qwen3.6 Flash
        contextWindow: 1000000
      - id: deepseek-v3.2
        name: DeepSeek V3.2
        contextWindow: 128000
      - id: qwen3.7-flash
        name: Qwen3.7 Flash
        contextWindow: 1000000
      - id: qwen3.8-flash
        name: Qwen3.8 Flash
        contextWindow: 1000000
      - id: gpt-5.6-luna-fast
        name: GPT-5.6 Luna Fast
        contextWindow: 1050000
      - id: mimo-v2.6-flash
        name: MiMo V2.6 Flash
        contextWindow: 1048576
      - id: gpt-6-luna-fast
        name: GPT-6 Luna Fast
        contextWindow: 1050000
      - id: claude-haiku-5.5
        name: Claude Haiku 5.5
        contextWindow: 1000000
      - id: deepseek-v4.1-flash-1017
        name: DeepSeek V4.1 Flash 1017
        contextWindow: 1048576
      - id: deepseek-v4.1-flash-1017-fast
        name: DeepSeek V4.1 Flash 1017 Fast
        contextWindow: 1048576
      - id: minimax-m3.1-flash
        name: Minimax M3.1 Flash
        contextWindow: 1000000
      - id: muse-ember
        name: Muse Ember
        contextWindow: 1048576
      - id: "muse-ember-1.1:free"
        name: Muse Ember 1.1 (free)
        contextWindow: 1048576
      - id: qwen4-35b-a3b
        name: Qwen4 35b A3b
        contextWindow: 1000000
`;

const CONFIG_YML = `setupVersion: 3
modelRoles:
  default: tokenharbor/muse-ember-1.1:free
bash:
  gitGuard: true
defaultThinkingLevel: auto
update:
  auto: false
`;

const state = readLuxorState();
const oldSnapshotId = state.snapshotId;
const sandbox = createLuxorClient();

try {
  logVm(`Booting Luxor builder (${state.cpuCores} vCPU / ${state.memoryMb} MiB)...`);
  const session = await sandbox.create({
    name: `${state.baseName}-builder-${Date.now()}`,
    cpuCores: state.cpuCores,
    memoryMb: state.memoryMb,
    diskSizeGb: state.diskSizeGb,
    maxDurationMs: BUILDER_MAX_DURATION_MS,
    allowOutbound: true,
    ...(state.secretPolicy ? { secretPolicies: [state.secretPolicy] } : {}),
    env: {
      GH_TOKEN: 'secrets://GH_TOKEN',
      TOKENHARBOR_API_KEY: 'secrets://TOKENHARBOR_API_KEY',
    },
    tags: ['orca-builder', 'gitg'],
  });

  try {
    if (session.networkMode === 'RESTRICTED') {
      throw new Error(
        `Luxor sandbox networkMode is RESTRICTED (${session.networkRestrictionReason}); credits and full outbound access are required.`,
      );
    }

    const probeOut = await execInSession(
      session,
      `set -euo pipefail
echo "DETECTED_USER=$(id -un)"
echo "DETECTED_HOME=$HOME"
for cmd in bun node git gh docker chromium google-chrome; do
  command -v "$cmd" >/dev/null 2>&1 && echo "TOOL_$cmd=yes" || echo "TOOL_$cmd=no"
done
docker info >/dev/null 2>&1 && echo "DOCKER_RUNNING=yes" || echo "DOCKER_RUNNING=no"`,
    );

    const userMatch = /^DETECTED_USER=(.+)$/m.exec(probeOut);
    const homeMatch = /^DETECTED_HOME=(.+)$/m.exec(probeOut);
    const detectedUser = userMatch?.[1]?.trim() || state.sshUser;
    const detectedHome = homeMatch?.[1]?.trim() || `/home/${detectedUser}`;
    const projectRoot = `${detectedHome}/gitg`;

    await execInSession(
      session,
      `set -euo pipefail
arch="$(uname -m)"
case "$arch" in
  x86_64)
    omp_url="https://github.com/can1357/oh-my-pi/releases/download/${OMP_VERSION}/omp-linux-x64"
    omp_sha="${OMP_SHA256_X64}"
    ;;
  aarch64)
    omp_url="https://github.com/can1357/oh-my-pi/releases/download/${OMP_VERSION}/omp-linux-arm64"
    omp_sha="${OMP_SHA256_ARM64}"
    ;;
  *)
    echo "Unsupported architecture: $arch" >&2
    exit 1
    ;;
esac

curl -fsSL "$omp_url" -o /tmp/omp
echo "$omp_sha  /tmp/omp" | sha256sum -c -
mkdir -p "$HOME/.local/bin"
install -m 0755 /tmp/omp "$HOME/.local/bin/omp"
rm -f /tmp/omp

for rc in "$HOME/.profile" "$HOME/.bashrc"; do
  [ -f "$rc" ] || touch "$rc"
  if ! grep -qF '.local/bin' "$rc"; then
    printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$rc"
  fi
done

mkdir -p "$HOME/.omp/agent"
chmod 700 "$HOME/.omp" "$HOME/.omp/agent"
cat <<'MODELS_EOF' > "$HOME/.omp/agent/models.yml"
${MODELS_YML}MODELS_EOF
cat <<'CONFIG_EOF' > "$HOME/.omp/agent/config.yml"
${CONFIG_YML}CONFIG_EOF
chmod 600 "$HOME/.omp/agent/models.yml" "$HOME/.omp/agent/config.yml"

cat <<'GITCONFIG_EOF' > "$HOME/.gitconfig"
[http "https://github.com/"]
	extraHeader = Authorization: Basic secrets://GH_GIT_BASIC
	version = HTTP/1.1
	followRedirects = false
[credential]
	helper = 
GITCONFIG_EOF
chmod 600 "$HOME/.gitconfig"`,
      300_000,
    );

    await execInSession(
      session,
      `set -euo pipefail
GIT_TERMINAL_PROMPT=0 git ls-remote https://github.com/mbayue/gitg.git HEAD
command -v omp && omp --version
omp --model tokenharbor/muse-ember-1.1:free --thinking off --no-tools --no-session -p 'Reply with exactly OK' </dev/null`,
      120_000,
    );

    await syncRepoInSession(session, projectRoot, state.repoUrl, state.repoRef);

    const qRoot = quoteBashSingle(projectRoot);
    const qDetectedHome = quoteBashSingle(detectedHome);

    logVm('Upgrading Bun to v1.4.5 and installing native PostgreSQL + pgvector inside builder...');
    await execInSession(
      session,
      `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq postgresql postgresql-common ca-certificates curl gnupg unzip
case "$(uname -m)" in
  x86_64) bun_asset="bun-linux-x64" ;;
  aarch64) bun_asset="bun-linux-aarch64" ;;
  *)
    echo "Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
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
bunx --version
PG_VER="$(pg_lsclusters -h | awk 'NR==1{print $1}')"
if apt-cache show "postgresql-\${PG_VER}-pgvector" >/dev/null 2>&1; then
  apt-get install -y -qq "postgresql-\${PG_VER}-pgvector"
else
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  apt-get install -y -qq postgresql-17 postgresql-17-pgvector
  PG_VER="17"
fi
service postgresql start || pg_ctlcluster "$PG_VER" main start
su - postgres -c "psql -v ON_ERROR_STOP=1" <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gitg') THEN
    CREATE ROLE gitg LOGIN SUPERUSER PASSWORD 'gitg';
  ELSE
    ALTER ROLE gitg WITH LOGIN SUPERUSER PASSWORD 'gitg';
  END IF;
END
$$;
SELECT 'CREATE DATABASE gitg OWNER gitg' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'gitg')\\gexec
SELECT 'CREATE DATABASE gitg_test OWNER gitg' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'gitg_test')\\gexec
\\connect gitg
CREATE EXTENSION IF NOT EXISTS vector;
\\connect gitg_test
CREATE EXTENSION IF NOT EXISTS vector;
SQL
PGPASSWORD=gitg psql -h 127.0.0.1 -U gitg -d gitg_test -Atc "SELECT extname FROM pg_extension WHERE extname = 'vector';" | grep -qx vector
echo "PG_READY_VER=$PG_VER"`,
      600_000,
      'root',
    );

    logVm('Installing repo dependencies and Playwright Chromium...');
    await execInSession(
      session,
      `set -euo pipefail
cd ${qRoot}
bun --version
bun install --frozen-lockfile
bunx playwright install chromium`,
      600_000,
    );

    logVm('Installing Playwright Chromium OS dependencies...');
    await execInSession(
      session,
      `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
cd ${qRoot}
BUNX_BIN="$(command -v bunx || echo ${qDetectedHome}/.bun/bin/bunx)"
"$BUNX_BIN" playwright install-deps chromium`,
      600_000,
      'root',
    );

    await execInSession(
      session,
      `set -euo pipefail
PGPASSWORD=gitg psql -h 127.0.0.1 -U gitg -d gitg_test -Atc "SELECT extname FROM pg_extension WHERE extname = 'vector';" | grep -qx vector
ls -d "$HOME/.cache/ms-playwright"/chromium* >/dev/null
echo "TOOLCHAIN_READY=yes"`,
      60_000,
    );

    logVm(`Snapshotting builder session ${session.id} as ${state.baseName}...`);
    const snapshot = await session.snapshot({ name: state.baseName });
    const nextState = writeLuxorState({
      workspaceId: session.workspaceId || state.workspaceId,
      snapshotId: snapshot.id,
      sshUser: detectedUser,
      projectRoot,
    });

    await session.close();
    if (oldSnapshotId && oldSnapshotId !== snapshot.id) {
      logVm(`Deleting previous snapshot ${oldSnapshotId}...`);
      await sandbox.deleteSnapshot(oldSnapshotId);
    }
    const cost = await sandbox.getSessionCost(session.id).catch(() => null);
    if (cost?.totalUsd) {
      logVm(`Builder session cost: $${cost.totalUsd} (${cost.billedRunningSeconds}s running).`);
    }

    emitJsonLine(nextState);
  } finally {
    await session.closeIfOpen();
  }
} finally {
  sandbox.close();
}
