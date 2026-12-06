import { describe, expect, it } from 'bun:test';
import { createLogger, redactSecrets, serializeErrorForLog } from '@server/lib/logger';
import { captureLogs } from '@server/test-helpers';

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

  it('redacts secret keys at arbitrary nesting depth', () => {
    const capture = captureLogs();
    const logger = createLogger({ destination: capture.destination });

    logger.info(
      {
        l1: {
          l2: {
            l3: {
              l4: {
                l5: {
                  l6: {
                    GITHUB_TOKEN: 'deep-six-token',
                    x_github_token: 'deep-header-secret',
                    fine: 'keep-me',
                  },
                },
              },
            },
          },
        },
      },
      'deep payload',
    );

    const serialized = JSON.stringify(capture.entries());
    expect(serialized).not.toContain('deep-six-token');
    expect(serialized).not.toContain('deep-header-secret');

    expect(capture.entries()[0]).toMatchObject({
      l1: {
        l2: {
          l3: {
            l4: {
              l5: {
                l6: {
                  GITHUB_TOKEN: '[REDACTED]',
                  x_github_token: '[REDACTED]',
                  fine: 'keep-me',
                },
              },
            },
          },
        },
      },
    });
  });

  it('redacts BYOK credential headers and proxy authorization', () => {
    const capture = captureLogs();
    const logger = createLogger({ destination: capture.destination });

    logger.info(
      {
        headers: {
          'x-github-token': 'byok-github-secret',
          'X-Api-Key': 'byok-api-secret',
          'x-openai-api-key': 'byok-openai-secret',
          'x-anthropic-api-key': 'byok-anthropic-secret',
          'x-goog-api-key': 'byok-google-secret',
          'proxy-authorization': 'byok-proxy-secret',
          'X-Request-Id': 'req_9',
        },
      },
      'request headers',
    );

    const serialized = JSON.stringify(capture.entries());
    for (const secret of [
      'byok-github-secret',
      'byok-api-secret',
      'byok-openai-secret',
      'byok-anthropic-secret',
      'byok-google-secret',
      'byok-proxy-secret',
    ]) {
      expect(serialized).not.toContain(secret);
    }

    expect(capture.entries()[0]).toMatchObject({
      headers: {
        'x-github-token': '[REDACTED]',
        'X-Api-Key': '[REDACTED]',
        'x-openai-api-key': '[REDACTED]',
        'x-anthropic-api-key': '[REDACTED]',
        'x-goog-api-key': '[REDACTED]',
        'proxy-authorization': '[REDACTED]',
        'X-Request-Id': 'req_9',
      },
    });
  });

  it('handles circular references without throwing or leaking secrets', () => {
    const capture = captureLogs();
    const logger = createLogger({ destination: capture.destination });
    const circular: Record<string, unknown> = { token: 'circular-secret' };
    circular.self = circular;

    logger.info({ payload: circular }, 'circular payload');

    const serialized = JSON.stringify(capture.entries());
    expect(serialized).not.toContain('circular-secret');
    expect(serialized).toContain('[Circular]');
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

  it('scrubs compound snake_case and camelCase secret keys', () => {
    const raw = [
      'GITHUB_TOKEN=gh_secret_value',
      'client_secret=client-secret-value',
      'access_token=access-secret-value',
      'api_key=api-key-value',
      'DATABASE_URL=postgres://gitg:db-pass@localhost:5432/gitg',
    ].join(' ');

    const redacted = redactSecrets(raw);

    expect(redacted).not.toContain('gh_secret_value');
    expect(redacted).not.toContain('client-secret-value');
    expect(redacted).not.toContain('access-secret-value');
    expect(redacted).not.toContain('api-key-value');
    expect(redacted).not.toContain('db-pass');

    expect(redacted).toContain('GITHUB_TOKEN=[REDACTED]');
    expect(redacted).toContain('client_secret=[REDACTED]');
    expect(redacted).toContain('access_token=[REDACTED]');
    expect(redacted).toContain('api_key=[REDACTED]');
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

  it('falls back safely when the thrown value cannot be stringified', () => {
    expect(serializeErrorForLog(Object.create(null))).toEqual({
      type: 'UnknownError',
      message: '[unserializable error]',
    });
  });
});
