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
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.RATE_LIMIT_MAX).toBe(100);
    expect(env.RATE_LIMIT_WINDOW_MS).toBe(60_000);
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it('parses explicit overrides and coerces numeric values', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://gitg:gitg@localhost:5433/gitg',
      NODE_ENV: 'production',
      PORT: '8080',
      CORS_ORIGINS: 'https://gitg.xyz,http://localhost:5173',
      LOG_LEVEL: 'debug',
      RATE_LIMIT_MAX: '250',
      RATE_LIMIT_WINDOW_MS: '15000',
      GITHUB_TOKEN: 'ghp_example_token',
    });

    expect(env).toEqual({
      NODE_ENV: 'production',
      PORT: 8080,
      DATABASE_URL: 'postgresql://gitg:gitg@localhost:5433/gitg',
      CORS_ORIGINS: ['https://gitg.xyz', 'http://localhost:5173'],
      LOG_LEVEL: 'debug',
      RATE_LIMIT_MAX: 250,
      RATE_LIMIT_WINDOW_MS: 15_000,
      GITHUB_TOKEN: 'ghp_example_token',
    });
  });

  it('trims CORS entries and normalizes them to origins', () => {
    const env = parseEnv({
      ...BASE_ENV,
      CORS_ORIGINS: '  https://gitg.xyz/  , http://localhost:5173 ',
    });

    expect(env.CORS_ORIGINS).toEqual(['https://gitg.xyz', 'http://localhost:5173']);
  });

  it('treats a blank GITHUB_TOKEN as absent', () => {
    const env = parseEnv({ ...BASE_ENV, GITHUB_TOKEN: '   ' });

    expect(env.GITHUB_TOKEN).toBeUndefined();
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
