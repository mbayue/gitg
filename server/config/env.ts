import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export type RawEnv = Readonly<Record<string, string | undefined>>;

const DEFAULT_CORS_ORIGIN = 'http://localhost:5173';

const nodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');

type NodeEnv = z.infer<typeof nodeEnvSchema>;

const portSchema = z.coerce
  .number()
  .int('PORT must be an integer between 1 and 65535')
  .min(1, 'PORT must be an integer between 1 and 65535')
  .max(65535, 'PORT must be an integer between 1 and 65535')
  .default(3000);

const databaseUrlSchema = z
  .string()
  .min(1, 'DATABASE_URL is required')
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'postgres:' || url.protocol === 'postgresql:') && url.hostname.length > 0
      );
    } catch {
      return false;
    }
  }, 'DATABASE_URL must be a postgres:// or postgresql:// URL');

const corsOriginsSchema = z
  .string()
  .default(DEFAULT_CORS_ORIGIN)
  .transform((value, ctx) => {
    const entries = value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

    if (entries.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'CORS_ORIGINS must contain at least one http(s) origin',
      });
      return z.NEVER;
    }

    const origins: string[] = [];

    for (const entry of entries) {
      try {
        const url = new URL(entry);
        const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
        const isOriginOnly =
          url.pathname === '/' &&
          url.search === '' &&
          url.hash === '' &&
          url.username === '' &&
          url.password === '';

        if (!isHttp || !isOriginOnly) {
          ctx.addIssue({
            code: 'custom',
            message: 'CORS_ORIGINS entries must be http(s) origins without paths or credentials',
          });
          return z.NEVER;
        }

        origins.push(url.origin);
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'CORS_ORIGINS entries must be valid http(s) origins',
        });
        return z.NEVER;
      }
    }

    return origins;
  });

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

const logLevelSchema = z.enum(LOG_LEVELS).default('info');

const rateLimitMaxSchema = z.coerce
  .number()
  .int('RATE_LIMIT_MAX must be a positive integer')
  .positive('RATE_LIMIT_MAX must be a positive integer')
  .default(100);

const rateLimitWindowMsSchema = z.coerce
  .number()
  .int('RATE_LIMIT_WINDOW_MS must be a positive integer')
  .positive('RATE_LIMIT_WINDOW_MS must be a positive integer')
  .default(60_000);

function positiveIntSchema(name: string, defaultValue: number) {
  return z.coerce
    .number()
    .int(`${name} must be a positive integer`)
    .positive(`${name} must be a positive integer`)
    .default(defaultValue);
}

/** Stricter per-IP quota for `POST analyze`, separate from the global limiter. */
const analyzeRateLimitMaxSchema = positiveIntSchema('ANALYZE_RATE_LIMIT_MAX', 10);
const analyzeRateLimitWindowMsSchema = positiveIntSchema('ANALYZE_RATE_LIMIT_WINDOW_MS', 3_600_000);

/** Maximum queued `Analysis` rows allowed before new analyses get `503`. */
const analysisQueueMaxSchema = positiveIntSchema('ANALYSIS_QUEUE_MAX', 50);

/** Maximum concurrent SSE event streams per client IP and per process. */
const maxEventStreamsPerIpSchema = positiveIntSchema('MAX_EVENT_STREAMS_PER_IP', 6);
const maxEventStreamsPerProcessSchema = positiveIntSchema('MAX_EVENT_STREAMS_PER_PROCESS', 500);

const githubTokenSchema = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

/**
 * OpenUI Gateway secret for Ask. Server-only; a blank `.env` placeholder is
 * treated as absent so Ask answers `503` instead of failing startup. The value
 * is never included in validation errors or logs.
 */
const thesysApiKeySchema = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

export const TOKEN_HMAC_SECRET_MIN_LENGTH = 32;

export const WORKER_MODES = ['inline', 'off'] as const;

export type WorkerMode = (typeof WORKER_MODES)[number];

/** Where the `AnalysisJob` consumer runs: inside the API process (default) or nowhere. */
const workerModeSchema = z.enum(WORKER_MODES).default('inline');

/** `pg-boss` queue for analyses; overridable so parallel test runs never cross-consume. */
const analysisQueueNameSchema = z
  .string()
  .trim()
  .min(1, 'ANALYSIS_QUEUE_NAME must not be blank')
  .default('analysis');

/**
 * Trust forwarded client IP headers in precedence order (`cf-connecting-ip`,
 * `x-real-ip`, leftmost `x-forwarded-for`). Defaults to `false`; enable only
 * behind a sanitized reverse proxy (lock origin to Cloudflare when using
 * Cloudflare; strip `cf-connecting-ip` and overwrite `x-real-ip` on
 * non-Cloudflare edge proxies).
 */
const trustProxySchema = z.preprocess(
  (value) => {
    if (value === undefined) return false;
    if (typeof value === 'boolean') return value;
    if (typeof value !== 'string') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === '' || normalized === 'false' || normalized === '0') return false;
    if (normalized === 'true' || normalized === '1') return true;
    return value;
  },
  z.boolean({ error: 'TRUST_PROXY must be true, false, 1, or 0' }),
);

/**
 * AES-256-GCM key for private-repository tokens in `AnalysisJob` payloads. A
 * blank `.env` placeholder is treated as absent; inline development and tests
 * generate a fresh per-boot key, while every other mode requires it. Values are
 * never included in validation errors.
 */
const tokenEncryptionKeySchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
  z.string().min(32, 'TOKEN_ENCRYPTION_KEY must be at least 32 characters').optional(),
);

/**
 * Isolates private-repository snapshots by `HMAC-SHA256(secret, token)`. A blank
 * value is treated as absent so `.env` placeholders never fail local startup;
 * the object transform below requires it in production and generates a fresh
 * per-boot secret otherwise. The value is never included in validation errors.
 */
const tokenHmacSecretSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
  z
    .string()
    .min(
      TOKEN_HMAC_SECRET_MIN_LENGTH,
      `TOKEN_HMAC_SECRET must be at least ${TOKEN_HMAC_SECRET_MIN_LENGTH} characters`,
    )
    .optional(),
);

/** A fresh 32-byte hex secret for a per-boot HMAC secret or encryption key. */
function generateSecret(): string {
  return randomBytes(32).toString('hex');
}

export interface ParseEnvOptions {
  /** `worker` is the standalone analysis worker entry; it always needs stable secrets. */
  readonly role?: 'api' | 'worker';
}

function stableSecretsReason(
  env: { readonly NODE_ENV: NodeEnv; readonly WORKER_MODE: WorkerMode },
  role: 'api' | 'worker',
): string | null {
  if (role === 'worker') return 'the analysis worker';
  if (env.NODE_ENV === 'production') return 'production';
  if (env.WORKER_MODE === 'off') return 'WORKER_MODE=off';
  return null;
}

function buildEnvSchema(options: ParseEnvOptions) {
  return z
    .object({
      NODE_ENV: nodeEnvSchema,
      PORT: portSchema,
      DATABASE_URL: databaseUrlSchema,
      CORS_ORIGINS: corsOriginsSchema,
      TRUST_PROXY: trustProxySchema,
      LOG_LEVEL: logLevelSchema,
      RATE_LIMIT_MAX: rateLimitMaxSchema,
      RATE_LIMIT_WINDOW_MS: rateLimitWindowMsSchema,
      ANALYZE_RATE_LIMIT_MAX: analyzeRateLimitMaxSchema,
      ANALYZE_RATE_LIMIT_WINDOW_MS: analyzeRateLimitWindowMsSchema,
      ANALYSIS_QUEUE_MAX: analysisQueueMaxSchema,
      ANALYSIS_QUEUE_NAME: analysisQueueNameSchema,
      MAX_EVENT_STREAMS_PER_IP: maxEventStreamsPerIpSchema,
      MAX_EVENT_STREAMS_PER_PROCESS: maxEventStreamsPerProcessSchema,
      GITHUB_TOKEN: githubTokenSchema,
      THESYS_API_KEY: thesysApiKeySchema,
      TOKEN_HMAC_SECRET: tokenHmacSecretSchema,
      WORKER_MODE: workerModeSchema,
      TOKEN_ENCRYPTION_KEY: tokenEncryptionKeySchema,
    })
    .transform((env, ctx) => {
      const reason = stableSecretsReason(env, options.role ?? 'api');
      let missing = false;

      if (reason !== null && env.TOKEN_HMAC_SECRET === undefined) {
        missing = true;
        ctx.addIssue({
          code: 'custom',
          path: ['TOKEN_HMAC_SECRET'],
          message: `TOKEN_HMAC_SECRET is required for ${reason}`,
        });
      }

      if (reason !== null && env.TOKEN_ENCRYPTION_KEY === undefined) {
        missing = true;
        ctx.addIssue({
          code: 'custom',
          path: ['TOKEN_ENCRYPTION_KEY'],
          message: `TOKEN_ENCRYPTION_KEY is required for ${reason}`,
        });
      }

      if (missing) return z.NEVER;

      return {
        ...env,
        TOKEN_HMAC_SECRET: env.TOKEN_HMAC_SECRET ?? generateSecret(),
        TOKEN_ENCRYPTION_KEY: env.TOKEN_ENCRYPTION_KEY ?? generateSecret(),
      };
    });
}

export type Env = z.infer<ReturnType<typeof buildEnvSchema>>;

export interface EnvIssue {
  readonly path: string;
  readonly message: string;
}

export class EnvValidationError extends Error {
  readonly issues: readonly EnvIssue[];

  constructor(issues: readonly EnvIssue[]) {
    const details = issues.map((issue) => `  - ${issue.path}: ${issue.message}`).join('\n');
    super(`Invalid environment configuration:\n${details}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

export function parseEnv(rawEnv: RawEnv, options: ParseEnvOptions = {}): Env {
  const result = buildEnvSchema(options).safeParse(rawEnv);

  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => ({
        path: issue.path.map((segment) => String(segment)).join('.'),
        message: issue.message,
      })),
    );
  }

  return result.data;
}
