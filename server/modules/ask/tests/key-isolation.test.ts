import { describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createLogger } from '@server/lib/logger';
import type { AnalysisView } from '@server/modules/analyses';
import { createAskService } from '@server/modules/ask';
import { captureLogs } from '@server/test-helpers';
import { MockLanguageModelV3 } from 'ai/test';

const SENTINEL = 'sk-th-sentinel-never-in-a-bundle-log-or-error';
const ANALYSIS_ID = '11111111-2222-4333-8444-555555555555';

const ENV = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg_test',
  LOG_LEVEL: 'debug',
  // The configured key is server-only test input; it must never surface.
  THESYS_API_KEY: SENTINEL,
});

const ANALYSIS: AnalysisView = {
  id: ANALYSIS_ID,
  repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
  commitSha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'main',
  status: 'completed',
  stage: 'analysis.completed',
  progress: 100,
  errorCode: null,
  truncated: false,
  counts: { files: 1, folders: 1, nodes: 2, edges: 1 },
  packages: [],
  dependencies: [],
  diagnostics: [],
  createdAt: '2026-12-11T14:35:00.000Z',
  updatedAt: '2026-12-11T14:36:03.788Z',
  startedAt: '2026-12-11T14:35:10.000Z',
  completedAt: '2026-12-11T14:36:03.788Z',
};

async function sourceFiles(glob: string): Promise<Array<{ path: string; text: string }>> {
  const files: Array<{ path: string; text: string }> = [];
  for await (const path of new Bun.Glob(glob).scan({ cwd: '.' })) {
    const normalized = path.replaceAll('\\', '/');
    files.push({ path: normalized, text: await Bun.file(normalized).text() });
  }
  return files;
}

describe('the provider key stays server-only', () => {
  it('never appears in a browser source file', async () => {
    const files = await sourceFiles('src/**/*.{ts,tsx}');
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file.text).not.toContain('THESYS_API_KEY');
      expect(file.text).not.toContain('api.thesys.dev');
    }
  });

  it('never appears in the shared spec the server prompts from', async () => {
    const spec = await Bun.file('shared/answer-library.spec.ts').text();
    expect(spec).not.toContain('THESYS_API_KEY');
    expect(spec).not.toContain(SENTINEL);
  });

  it('is never echoed in a problem response or a log entry', async () => {
    const logs = captureLogs();
    const logger = createLogger({ level: 'debug', destination: logs.destination });
    const model = new MockLanguageModelV3({
      modelId: 'fake-answer',
      doStream: async () => {
        throw Object.assign(new Error(`provider rejected ${SENTINEL}`), { status: 500 });
      },
    });
    const askService = createAskService({
      readAnalysis: async () => ANALYSIS,
      model,
      logger,
    });
    const app = createApp({
      env: ENV,
      logger,
      checkHealth: async () => ({ ok: true, database: 'ok', pgvector: true }),
      askService,
    });
    await app.modules;

    const response = await app.handle(
      new Request(`http://localhost/api/v1/analyses/${ANALYSIS_ID}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'How many files were indexed?' }),
      }),
    );

    const body = await response.text();
    expect(response.status).toBe(502);
    expect(body).not.toContain(SENTINEL);
    for (const entry of logs.entries()) {
      expect(JSON.stringify(entry)).not.toContain(SENTINEL);
    }
  });
});
