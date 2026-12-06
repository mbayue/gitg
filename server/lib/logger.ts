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

export interface SerializedError {
  readonly type: string;
  readonly message: string;
  readonly stack?: string;
  readonly cause?: SerializedError;
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(:\/\/[^:\s/@]+:)[^@\s]+@/g, '$1[REDACTED]@'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]'],
  [
    /(\b(?:token|access_token|refresh_token|api_key|apikey|key|secret|password)=)[^&\s]+/gi,
    '$1[REDACTED]',
  ],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED]'],
];

export function redactSecrets(value: string): string {
  return SECRET_PATTERNS.reduce(
    (redacted, [pattern, replacement]) => redacted.replace(pattern, replacement),
    value,
  );
}

/**
 * Error messages and stacks routinely embed connection strings and bearer
 * tokens. Keep the diagnostic shape (type, message, stack) while scrubbing
 * credential material before it reaches a log sink.
 */
export function serializeErrorForLog(error: unknown, depth = 0): SerializedError {
  if (error instanceof Error) {
    return {
      type: error.name || 'Error',
      message: redactSecrets(error.message),
      ...(error.stack ? { stack: redactSecrets(error.stack) } : {}),
      ...(depth < 2 && error.cause instanceof Error
        ? { cause: serializeErrorForLog(error.cause, depth + 1) }
        : {}),
    };
  }

  return {
    type: 'UnknownError',
    message: redactSecrets(String(error)),
  };
}
