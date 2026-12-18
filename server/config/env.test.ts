import { describe, expect, it } from 'bun:test';
import { EnvValidationError, parseEnv } from '@server/config/env';

const BASE_ENV = {
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg',
} as const;

describe('parseEnv', () => {
  it('applies development defaults for every optional setting', () => {
    const env = parseEnv(BASE_ENV);

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.DATABASE_URL).toBe(BASE_ENV.DATABASE_URL);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173']);
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.RATE_LIMIT_MAX).toBe(100);
    expect(env.RATE_LIMIT_WINDOW_MS).toBe(60_000);
    expect(env.ANALYZE_RATE_LIMIT_MAX).toBe(10);
    expect(env.ANALYZE_RATE_LIMIT_WINDOW_MS).toBe(3_600_000);
    expect(env.ANALYSIS_QUEUE_MAX).toBe(50);
    expect(env.MAX_EVENT_STREAMS_PER_IP).toBe(6);
    expect(env.MAX_EVENT_STREAMS_PER_PROCESS).toBe(500);
    expect(env.ANALYSIS_QUEUE_NAME).toBe('analysis');
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.THESYS_API_KEY).toBeUndefined();
    expect(env.TOKEN_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parses explicit overrides and coerces numeric values', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://gitg:gitg@localhost:5433/gitg',
      NODE_ENV: 'production',
      PORT: '8080',
      CORS_ORIGINS: 'https://gitg.xyz,http://localhost:5173',
      TRUST_PROXY: 'true',
      LOG_LEVEL: 'debug',
      RATE_LIMIT_MAX: '250',
      RATE_LIMIT_WINDOW_MS: '15000',
      GITHUB_TOKEN: 'ghp_example_token',
      THESYS_API_KEY: '  sk-th-example  ',
      TOKEN_HMAC_SECRET: 'x'.repeat(40),
      TOKEN_ENCRYPTION_KEY: 'y'.repeat(40),
    });

    expect(env).toEqual({
      NODE_ENV: 'production',
      PORT: 8080,
      DATABASE_URL: 'postgresql://gitg:gitg@localhost:5433/gitg',
      CORS_ORIGINS: ['https://gitg.xyz', 'http://localhost:5173'],
      TRUST_PROXY: true,
      LOG_LEVEL: 'debug',
      RATE_LIMIT_MAX: 250,
      RATE_LIMIT_WINDOW_MS: 15_000,
      ANALYZE_RATE_LIMIT_MAX: 10,
      ANALYZE_RATE_LIMIT_WINDOW_MS: 3_600_000,
      ANALYSIS_QUEUE_MAX: 50,
      MAX_EVENT_STREAMS_PER_IP: 6,
      MAX_EVENT_STREAMS_PER_PROCESS: 500,
      ANALYSIS_QUEUE_NAME: 'analysis',
      GITHUB_TOKEN: 'ghp_example_token',
      THESYS_API_KEY: 'sk-th-example',
      TOKEN_HMAC_SECRET: 'x'.repeat(40),
      WORKER_MODE: 'inline',
      TOKEN_ENCRYPTION_KEY: 'y'.repeat(40),
    });
  });

  it('trims CORS entries and normalizes them to origins', () => {
    const env = parseEnv({
      ...BASE_ENV,
      CORS_ORIGINS: '  https://gitg.xyz/  , http://localhost:5173 ',
    });

    expect(env.CORS_ORIGINS).toEqual(['https://gitg.xyz', 'http://localhost:5173']);
  });

  it('parses TRUST_PROXY booleans and rejects invalid strings', () => {
    expect(parseEnv({ ...BASE_ENV, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(true);
    expect(parseEnv({ ...BASE_ENV, TRUST_PROXY: '0' }).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...BASE_ENV, TRUST_PROXY: 'FALSE' }).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...BASE_ENV, TRUST_PROXY: '   ' }).TRUST_PROXY).toBe(false);
    expect(() => parseEnv({ ...BASE_ENV, TRUST_PROXY: 'yes' })).toThrow(
      /TRUST_PROXY must be true, false, 1, or 0/,
    );
  });

  it('treats a blank GITHUB_TOKEN as absent', () => {
    const env = parseEnv({ ...BASE_ENV, GITHUB_TOKEN: '   ' });

    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it('treats a blank THESYS_API_KEY as absent', () => {
    const env = parseEnv({ ...BASE_ENV, THESYS_API_KEY: '   ' });

    expect(env.THESYS_API_KEY).toBeUndefined();
  });

  it('rejects a PORT outside the TCP port range', () => {
    expect(() => parseEnv({ ...BASE_ENV, PORT: '70000' })).toThrow(
      /PORT must be an integer between 1 and 65535/,
    );
  });

  it('does not mutate the provided environment object', () => {
    const rawEnv = {
      ...BASE_ENV,
      PORT: '4000',
    };

    parseEnv(rawEnv);

    expect(rawEnv).toEqual({
      DATABASE_URL: BASE_ENV.DATABASE_URL,
      PORT: '4000',
    });
  });

  it('throws a typed error when DATABASE_URL is missing', () => {
    expect(() => parseEnv({})).toThrow(EnvValidationError);
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('throws when DATABASE_URL is not a PostgreSQL URL', () => {
    expect(() => parseEnv({ DATABASE_URL: 'mysql://localhost/gitg' })).toThrow(
      /DATABASE_URL must be a postgres:\/\/ or postgresql:\/\/ URL/,
    );
  });

  it('reports every invalid value in a single fail-fast error', () => {
    expect(() =>
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: 'staging',
        PORT: 'not-a-port',
        CORS_ORIGINS: 'not-a-url',
        LOG_LEVEL: 'verbose',
        RATE_LIMIT_MAX: '0',
        RATE_LIMIT_WINDOW_MS: '-1',
        ANALYZE_RATE_LIMIT_MAX: '0',
        ANALYZE_RATE_LIMIT_WINDOW_MS: '-1',
        ANALYSIS_QUEUE_MAX: '0',
        MAX_EVENT_STREAMS_PER_IP: '0',
        MAX_EVENT_STREAMS_PER_PROCESS: '0',
      }),
    ).toThrow(EnvValidationError);

    try {
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: 'staging',
        PORT: 'not-a-port',
        CORS_ORIGINS: 'not-a-url',
        LOG_LEVEL: 'verbose',
        RATE_LIMIT_MAX: '0',
        RATE_LIMIT_WINDOW_MS: '-1',
        ANALYZE_RATE_LIMIT_MAX: '0',
        ANALYZE_RATE_LIMIT_WINDOW_MS: '-1',
        ANALYSIS_QUEUE_MAX: '0',
        MAX_EVENT_STREAMS_PER_IP: '0',
        MAX_EVENT_STREAMS_PER_PROCESS: '0',
      });
      throw new Error('expected parseEnv to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      if (!(error instanceof EnvValidationError)) {
        throw error;
      }

      const keys = error.issues.map((issue) => issue.path);

      expect(keys).toContain('NODE_ENV');
      expect(keys).toContain('PORT');
      expect(keys).toContain('CORS_ORIGINS');
      expect(keys).toContain('LOG_LEVEL');
      expect(keys).toContain('RATE_LIMIT_MAX');
      expect(keys).toContain('RATE_LIMIT_WINDOW_MS');
      expect(keys).toContain('ANALYZE_RATE_LIMIT_MAX');
      expect(keys).toContain('ANALYZE_RATE_LIMIT_WINDOW_MS');
      expect(keys).toContain('ANALYSIS_QUEUE_MAX');
      expect(keys).toContain('MAX_EVENT_STREAMS_PER_IP');
      expect(keys).toContain('MAX_EVENT_STREAMS_PER_PROCESS');
    }
  });

  it('never includes secret values in validation errors', () => {
    const secret = 'super-secret-password';

    try {
      parseEnv({ DATABASE_URL: `mysql://gitg:${secret}@localhost:5432/gitg` });
      throw new Error('expected parseEnv to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect(String(error)).not.toContain(secret);
    }
  });
});

describe('parseEnv TOKEN_HMAC_SECRET', () => {
  it('generates a fresh ephemeral 32-byte hex secret when omitted in development', () => {
    const first = parseEnv(BASE_ENV);
    const second = parseEnv(BASE_ENV);

    expect(first.TOKEN_HMAC_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(second.TOKEN_HMAC_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(first.TOKEN_HMAC_SECRET).not.toBe(second.TOKEN_HMAC_SECRET);
  });

  it('generates an ephemeral secret when omitted in test', () => {
    const env = parseEnv({ ...BASE_ENV, NODE_ENV: 'test' });

    expect(env.TOKEN_HMAC_SECRET).toMatch(/^[0-9a-f]{64}$/);
  });

  it('treats a blank secret as absent and generates one', () => {
    const env = parseEnv({ ...BASE_ENV, TOKEN_HMAC_SECRET: '   ' });

    expect(env.TOKEN_HMAC_SECRET).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps an explicit secret of at least 32 characters', () => {
    const secret = 'a'.repeat(32);

    expect(parseEnv({ ...BASE_ENV, TOKEN_HMAC_SECRET: secret }).TOKEN_HMAC_SECRET).toBe(secret);
  });

  it('requires a secret in production', () => {
    expect(() => parseEnv({ ...BASE_ENV, NODE_ENV: 'production' })).toThrow(EnvValidationError);
    expect(() => parseEnv({ ...BASE_ENV, NODE_ENV: 'production' })).toThrow(/TOKEN_HMAC_SECRET/);
  });

  it('rejects a production secret shorter than 32 characters without echoing it', () => {
    const secret = 'short-secret-value';

    try {
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: 'production',
        TOKEN_HMAC_SECRET: secret,
        TOKEN_ENCRYPTION_KEY: 'y'.repeat(40),
      });
      throw new Error('expected parseEnv to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect(String(error)).toContain('TOKEN_HMAC_SECRET');
      expect(String(error)).not.toContain(secret);
    }
  });
});

describe('parseEnv TOKEN_ENCRYPTION_KEY', () => {
  it('generates a fresh ephemeral key when omitted in inline development or test', () => {
    const first = parseEnv(BASE_ENV);
    const second = parseEnv({ ...BASE_ENV, NODE_ENV: 'test' });

    expect(first.TOKEN_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(second.TOKEN_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(first.TOKEN_ENCRYPTION_KEY).not.toBe(second.TOKEN_ENCRYPTION_KEY);
  });

  it('treats a blank key as absent and generates one in inline development', () => {
    const env = parseEnv({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: '   ' });

    expect(env.TOKEN_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps an explicit key of at least 32 characters', () => {
    const key = 'e'.repeat(32);

    expect(parseEnv({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: key }).TOKEN_ENCRYPTION_KEY).toBe(key);
  });
});

describe('parseEnv stable secrets outside inline development', () => {
  const HMAC = 'stable-hmac-secret-value-at-least-32-chars';
  const ENCRYPTION = 'stable-encryption-key-value-at-least-32-chars';

  function captureError(run: () => unknown): EnvValidationError {
    try {
      run();
    } catch (error) {
      if (error instanceof EnvValidationError) return error;
      throw error;
    }
    throw new Error('expected parseEnv to throw');
  }

  it('requires both secrets once WORKER_MODE is off', () => {
    const error = captureError(() =>
      parseEnv({ ...BASE_ENV, NODE_ENV: 'test', WORKER_MODE: 'off' }),
    );

    expect(error.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['TOKEN_HMAC_SECRET', 'TOKEN_ENCRYPTION_KEY']),
    );
    expect(String(error)).toContain('TOKEN_HMAC_SECRET');
    expect(String(error)).toContain('TOKEN_ENCRYPTION_KEY');
  });

  it('requires both secrets for the worker entry regardless of NODE_ENV', () => {
    const error = captureError(() =>
      parseEnv({ ...BASE_ENV, NODE_ENV: 'test', WORKER_MODE: 'inline' }, { role: 'worker' }),
    );

    expect(error.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['TOKEN_HMAC_SECRET', 'TOKEN_ENCRYPTION_KEY']),
    );
  });

  it('requires both secrets in production', () => {
    const error = captureError(() => parseEnv({ ...BASE_ENV, NODE_ENV: 'production' }));

    expect(error.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['TOKEN_HMAC_SECRET', 'TOKEN_ENCRYPTION_KEY']),
    );
  });

  it('names only the missing variable and never echoes the supplied secret', () => {
    const error = captureError(() =>
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: 'test',
        WORKER_MODE: 'off',
        TOKEN_ENCRYPTION_KEY: ENCRYPTION,
      }),
    );
    const text = String(error);

    expect(text).toContain('TOKEN_HMAC_SECRET');
    expect(text).not.toContain('TOKEN_ENCRYPTION_KEY');
    expect(text).not.toContain(ENCRYPTION);
  });

  it('accepts both secrets outside inline development and keeps them verbatim', () => {
    const env = parseEnv({
      ...BASE_ENV,
      NODE_ENV: 'test',
      WORKER_MODE: 'off',
      TOKEN_HMAC_SECRET: HMAC,
      TOKEN_ENCRYPTION_KEY: ENCRYPTION,
    });

    expect(env.TOKEN_HMAC_SECRET).toBe(HMAC);
    expect(env.TOKEN_ENCRYPTION_KEY).toBe(ENCRYPTION);
  });
});
