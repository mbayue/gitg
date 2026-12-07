import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const IV_BYTES = 12;

function keyBytes(key: string): Buffer {
  return createHash('sha256').update(key, 'utf8').digest();
}

/**
 * AES-256-GCM encryption for private-repository tokens in job payloads. The
 * format is `v1.<iv>.<tag>.<ciphertext>` with base64url fields.
 */
export function encryptToken(key: string, token: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(key), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

/** Decrypt a token produced by {@link encryptToken}; a tampered payload throws. */
export function decryptToken(key: string, payload: string): string {
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Encrypted token has an unsupported format.');
  }
  const [, ivPart, tagPart, ciphertextPart] = parts;
  if (ivPart === undefined || tagPart === undefined || ciphertextPart === undefined) {
    throw new Error('Encrypted token is malformed.');
  }

  const decipher = createDecipheriv('aes-256-gcm', keyBytes(key), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, 'base64url')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}
