import { timingSafeEqual } from 'node:crypto';
import { ApiProblemError } from '@server/lib/http/problem';
import { z } from 'zod';

/**
 * Opaque keyset cursor for `GET /repositories`. It carries the sort key of the
 * last item on the previous page (`completedAt`, `analysisId`) and is signed
 * with the analysis HMAC secret, so a tampered or hand-built cursor is rejected
 * with `400` instead of silently skipping or repeating rows.
 */
const CURSOR_VERSION = 1;
const CURSOR_CONTEXT = 'repository-list-cursor';
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const cursorPayloadSchema = z.object({
  v: z.literal(CURSOR_VERSION),
  completedAt: z.iso.datetime(),
  analysisId: z.uuid(),
});

export interface RepositoryListCursor {
  readonly completedAt: Date;
  readonly analysisId: string;
}

function invalidCursor(): ApiProblemError {
  return new ApiProblemError(400, 'The pagination cursor is invalid.', {
    type: 'https://gitg.xyz/problems/invalid-cursor',
    title: 'Invalid Cursor',
  });
}

function cursorHmac(secret: string, payload: string): Bun.CryptoHasher {
  const hasher = new Bun.CryptoHasher('sha256', secret);
  hasher.update(`${CURSOR_CONTEXT}:${payload}`);
  return hasher;
}

function sign(secret: string, payload: string): string {
  return cursorHmac(secret, payload).digest('base64url');
}

export function encodeRepositoryListCursor(cursor: RepositoryListCursor, secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      v: CURSOR_VERSION,
      completedAt: cursor.completedAt.toISOString(),
      analysisId: cursor.analysisId,
    }),
    'utf8',
  ).toString('base64url');
  return `${payload}.${sign(secret, payload)}`;
}

export function decodeRepositoryListCursor(value: string, secret: string): RepositoryListCursor {
  const parts = value.split('.');
  if (parts.length !== 2) throw invalidCursor();

  const [payload, signature] = parts;
  if (
    payload === undefined ||
    signature === undefined ||
    !BASE64URL.test(payload) ||
    !BASE64URL.test(signature)
  ) {
    throw invalidCursor();
  }

  const expected = cursorHmac(secret, payload).digest();
  const provided = Buffer.from(signature, 'base64url');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw invalidCursor();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }

  const result = cursorPayloadSchema.safeParse(parsed);
  if (!result.success) throw invalidCursor();

  return {
    completedAt: new Date(result.data.completedAt),
    analysisId: result.data.analysisId,
  };
}
