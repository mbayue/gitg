import type { LogLevel } from '@server/config/env';
import pino, { type DestinationStream, type Logger } from 'pino';

export interface CreateLoggerOptions {
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
  readonly base?: Record<string, unknown>;
}

const REDACTED = '[REDACTED]';

const SECRET_KEYS = [
  'authorization',
  'Authorization',
  'cookie',
  'Cookie',
  'token',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'githubToken',
  'GITHUB_TOKEN',
  'password',
  'passwd',
  'secret',
  'clientSecret',
  'client_secret',
  'apiKey',
  'api_key',
  'privateKey',
  'private_key',
  'DATABASE_URL',
  'databaseUrl',
  'databaseURL',
  'connectionString',
  'connection_string',
] as const;

const REDACTION_DEPTH = 4;

function createRedactPaths(): string[] {
  const paths = SECRET_KEYS.flatMap((key) =>
    Array.from({ length: REDACTION_DEPTH }, (_, depth) =>
      [...Array<string>(depth).fill('*'), key].join('.'),
    ),
  );

  paths.push('req.headers["set-cookie"]', 'res.headers["set-cookie"]', 'headers["set-cookie"]');

  return paths;
}

const REDACT_PATHS = createRedactPaths();

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: options.base ?? { service: 'gitg' },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
      },
      redact: {
        paths: REDACT_PATHS,
        censor: REDACTED,
      },
    },
    options.destination,
  );
}
