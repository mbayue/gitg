import { describe, expect, it } from 'bun:test';
import { createLogger, redactSecrets, serializeErrorForLog } from '@server/lib/logger';
import type { DestinationStream } from 'pino';

interface LogCapture {
  readonly destination: DestinationStream;
  entries: () => Array<Record<string, unknown>>;
}

function captureLogs(): LogCapture {
  const chunks: string[] = [];

  return {
    destination: {
      write(chunk: string) {
        chunks.push(chunk);
      },
    },
    entries() {
      return chunks
        .join('')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

describe('createLogger', () => {
  it('writes structured JSON log entries', () => {
    const capture = captureLogs();
    const logger = createLogger({ destination: capture.destination });

    logger.info({ requestId: 'req_1' }, 'request completed');

    const entries = capture.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'info',
      msg: 'request completed',
      requestId: 'req_1',
    });
  });

  it('redacts authorization and cookie request headers', () => {
    const capture = captureLogs();
    const logger = createLogger({ destination: capture.destination });

    logger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer header-secret',
            Authorization: 'Bearer uppercase-secret',
            cookie: 'session=cookie-secret',
            'set-cookie': 'sid=set-cookie-secret',
            'x-request-id': 'req_2',
          },
        },
      },
      'request received',
    );

    const serialized = JSON.stringify(capture.entries());
    expect(serialized).not.toContain('header-secret');
    expect(serialized).not.toContain('uppercase-secret');
    expect(serialized).not.toContain('cookie-secret');
    expect(serialized).not.toContain('set-cookie-secret');

    const entries = capture.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      req: {
        headers: {
          authorization: '[REDACTED]',
          Authorization: '[REDACTED]',
          cookie: '[REDACTED]',
          'set-cookie': '[REDACTED]',
          'x-request-id': 'req_2',
        },
      },
    });
  });

  it('redacts tokens, passwords, database URLs, and secret configuration fields', () => {
    const capture = captureLogs();
    const logger = createLogger({ destination: capture.destination });

    logger.info(
      {
        token: 'top-level-token',
        password: 'top-level-password',
        session: {
          accessToken: 'access-token-secret',
          refreshToken: 'refresh-token-secret',
        },
        config: {
          DATABASE_URL: 'postgres://gitg:db-password-secret@localhost:5432/gitg',
          GITHUB_TOKEN: 'github-token-secret',
          apiKey: 'api-key-secret',
          clientSecret: 'client-secret-value',
          PORT: 3000,
        },
        env: {
          DATABASE_URL: 'postgresql://gitg:env-db-password@localhost:5432/gitg',
        },
        deep: {
          outer: {
            inner: {
              DATABASE_URL: 'postgres://gitg:deep-db-password@localhost:5432/gitg',
              apiKey: 'deep-api-key-secret',
            },
          },
        },
      },
      'configuration loaded',
    );

    const serialized = JSON.stringify(capture.entries());
    const secrets = [
      'top-level-token',
      'top-level-password',
      'access-token-secret',
      'refresh-token-secret',
      'db-password-secret',
      'github-token-secret',
      'api-key-secret',
      'client-secret-value',
      'env-db-password',
      'deep-db-password',
      'deep-api-key-secret',
    ];

    for (const secret of secrets) {
      expect(serialized).not.toContain(secret);
    }

    const entries = capture.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      token: '[REDACTED]',
      password: '[REDACTED]',
      session: {
        accessToken: '[REDACTED]',
        refreshToken: '[REDACTED]',
      },
      config: {
        DATABASE_URL: '[REDACTED]',
        GITHUB_TOKEN: '[REDACTED]',
        apiKey: '[REDACTED]',
        clientSecret: '[REDACTED]',
        PORT: 3000,
      },
      env: {
        DATABASE_URL: '[REDACTED]',
      },
      deep: {
        outer: {
          inner: {
            DATABASE_URL: '[REDACTED]',
            apiKey: '[REDACTED]',
          },
        },
      },
    });
  });

  it('only emits entries at or above the configured level', () => {
    const capture = captureLogs();
    const logger = createLogger({ level: 'warn', destination: capture.destination });

    logger.info('suppressed entry');
    logger.warn('emitted entry');

    const entries = capture.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'warn',
      msg: 'emitted entry',
    });
  });
});

describe('redactSecrets', () => {
  it('scrubs credentials embedded in URLs, bearer headers, query strings, and GitHub tokens', () => {
    const githubToken = `ghp_${'a'.repeat(36)}`;
    const raw = [
      'connect postgres://gitg:url-password@localhost:5432/gitg',
      'authorization: Bearer header-secret',
      'callback?access_token=query-secret&ok=1',
      `env GITHUB_TOKEN=${githubToken}`,
    ].join(' ');

    const redacted = redactSecrets(raw);

    expect(redacted).not.toContain('url-password');
    expect(redacted).not.toContain('header-secret');
    expect(redacted).not.toContain('query-secret');
    expect(redacted).not.toContain(githubToken);
    expect(redacted).toContain('postgres://gitg:[REDACTED]@localhost:5432/gitg');
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).toContain('access_token=[REDACTED]');
  });
});

describe('serializeErrorForLog', () => {
  it('keeps type, message, stack, and cause while scrubbing credentials', () => {
    const error = new Error('db postgres://gitg:db-password@localhost:5432/gitg', {
      cause: new Error('request failed with Bearer nested-secret'),
    });

    const serialized = serializeErrorForLog(error);

    expect(serialized.type).toBe('Error');
    expect(serialized.message).toContain('postgres://gitg:[REDACTED]@localhost:5432/gitg');
    expect(serialized.stack).toContain('Error: db postgres://gitg:[REDACTED]');
    expect(serialized.cause).toMatchObject({
      type: 'Error',
      message: 'request failed with Bearer [REDACTED]',
    });
    expect(JSON.stringify(serialized)).not.toContain('db-password');
    expect(JSON.stringify(serialized)).not.toContain('nested-secret');
  });

  it('serializes non-Error throwables without crashing', () => {
    expect(serializeErrorForLog('token=plain-secret')).toEqual({
      type: 'UnknownError',
      message: 'token=[REDACTED]',
    });
  });
});
