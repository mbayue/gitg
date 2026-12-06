import type { LogLevel } from '@server/config/env';
import pino, { type DestinationStream, type Logger } from 'pino';

export interface CreateLoggerOptions {
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
  readonly base?: Record<string, unknown>;
}

const REDACTED = '[REDACTED]';
const UNSERIALIZABLE_ERROR = '[unserializable error]';

/**
 * Credential key names matched case-insensitively anywhere inside an object
 * key, so compound snake_case / camelCase / header spellings such as
 * `GITHUB_TOKEN`, `client_secret`, `access_token`, `apiKey`, `x-github-token`,
 * `x-openai-api-key`, `proxy-authorization`, and `DATABASE_URL` are all caught.
 * Substring matching is intentional: credential headers are multi-word
 * (`x-anthropic-api-key`) and exact-key lookups would miss them.
 */
const SECRET_KEY_PATTERN =
  /(authorization|cookie|token|secret|password|passwd|api[_-]?key|apikey|private[_-]?key|connection[_-]?string|database[_-]?url)/i;

function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

function isObjectLike(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

const CIRCULAR = '[Circular]';

/**
 * Recursively deep-clones a log value, censoring the value of any key that
 * looks like a credential at any depth. Class instances (`Error`, `Date`,
 * typed arrays / `Buffer`) are returned untouched so their serializers still
 * run. Circular and repeated references are handled with a `WeakSet`, so a
 * deeply nested or self-referential payload can never throw or loop.
 */
function redactDeep(value: unknown, seen: WeakSet<object>): unknown {
  if (!isObjectLike(value)) return value;
  if (value instanceof Date || value instanceof Error || ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return CIRCULAR;

  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactDeep(item, seen));
    }

    const clone: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      clone[key] = isSecretKey(key) ? REDACTED : redactDeep(item, seen);
    }

    return clone;
  } finally {
    seen.delete(value);
  }
}

function redactLogArg(value: unknown): unknown {
  return isObjectLike(value) ? redactDeep(value, new WeakSet()) : value;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: options.base ?? { service: 'gitg' },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
      },
      hooks: {
        // Sanitize the merging object (and every positional object) before
        // pino serializes it, so secret fields are censored at any depth.
        logMethod(inputArgs, method) {
          method.apply(this, inputArgs.map((arg) => redactLogArg(arg)) as typeof inputArgs);
        },
      },
      redact: {
        // Defense in depth for the one cookie field whose key is a hyphenated
        // multi-word name at a known path.
        paths: ['req.headers["set-cookie"]', 'res.headers["set-cookie"]', 'headers["set-cookie"]'],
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

/**
 * `String(error)` throws for objects without a prototype (`Object.create(null)`)
 * or a hostile `toString`. Serializing a thrown value must never itself throw
 * inside the 5xx handler, so fall back to a fixed, safe marker.
 */
function safeString(error: unknown): string {
  try {
    return String(error);
  } catch {
    return UNSERIALIZABLE_ERROR;
  }
}

/**
 * Environment dumps and connection strings embed credentials as compound keys
 * such as `GITHUB_TOKEN=...`, `client_secret=...`, `access_token=...`, and
 * `DATABASE_URL=...`. `_` and `-` are word characters, so a `\b` before the
 * keyword cannot match inside those names; match a maximal key run instead.
 */
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(:\/\/[^:\s/@]+:)[^@\s]+@/g, '$1[REDACTED]@'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]'],
  [
    /([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|apikey|private[_-]?key|connection[_-]?string|database[_-]?url)\s*[:=]\s*)[^\s&,;"'}\]]+/gi,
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
    message: redactSecrets(safeString(error)),
  };
}
