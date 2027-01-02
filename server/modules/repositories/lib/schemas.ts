import { z } from 'zod';

/**
 * Strict validators for the repositories `Module` identifiers. These are the
 * single trusted gate for `Repository` owner/name, `Revision` refs, and
 * repository-relative file paths; every archive entry and HTTP parameter is
 * validated through them so path traversal and malformed identifiers cannot
 * cross the trust boundary.
 */

export const OWNER_MAX_LENGTH = 39;
export const REPO_MAX_LENGTH = 100;
export const REF_MAX_LENGTH = 255;
export const RELATIVE_PATH_MAX_LENGTH = 4096;

/**
 * GitHub handle rule: 1-39 alphanumeric characters or single hyphens, never
 * beginning or ending with a hyphen (equivalent to GitHub's own username
 * pattern).
 */
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const REPO_PATTERN = /^[A-Za-z0-9._-]+$/;

function isControlCharacter(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    if (isControlCharacter(character.charCodeAt(0))) return true;
  }
  return false;
}

const FORBIDDEN_REF_CHARS = new Set(['~', '^', ':', '?', '*', '[', '\\']);

function hasForbiddenRefSyntax(value: string): boolean {
  if (/\s/.test(value) || hasControlCharacter(value)) return true;
  if (value === '@') return true;
  if (value.startsWith('/') || value.endsWith('/') || value.includes('//')) return true;
  if (value.startsWith('.') || value.endsWith('.') || value.includes('..')) return true;
  if (value.includes('@{')) return true;

  for (const ch of value) {
    if (FORBIDDEN_REF_CHARS.has(ch)) return true;
  }

  for (const segment of value.split('/')) {
    if (segment.length === 0 || segment.startsWith('.') || segment.endsWith('.lock')) {
      return true;
    }
  }

  return false;
}

export const ownerSchema = z
  .string()
  .regex(OWNER_PATTERN, 'owner must be a valid GitHub handle (1-39 characters)')
  .max(OWNER_MAX_LENGTH, 'owner must be a valid GitHub handle (1-39 characters)');

export const repoNameSchema = z
  .string()
  .max(REPO_MAX_LENGTH, 'repo must be 1-100 characters of letters, digits, ".", "_" or "-"')
  .regex(REPO_PATTERN, 'repo must be 1-100 characters of letters, digits, ".", "_" or "-"')
  .refine((value) => value !== '.' && value !== '..', 'repo must not be "." or ".."');

/**
 * Optional `Revision` ref (branch, tag, or commit SHA). Bounded to 255
 * characters and rejects empty strings, whitespace, control characters, and
 * Git-forbidden ref syntax (`git check-ref-format`).
 */
export const revisionRefSchema = z
  .string()
  .min(1, 'ref must not be empty')
  .max(REF_MAX_LENGTH, `ref must be at most ${REF_MAX_LENGTH} characters`)
  .refine(
    (value) => !hasForbiddenRefSyntax(value),
    'ref must be a valid Git branch, tag, or commit SHA',
  )
  .optional();

/** A full commit SHA, which always means the same commit. */
export const commitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/i, 'must be a full commit SHA')
  .transform((value) => value.toLowerCase());

/** The number of a pull request, as it stands in an address. */
export const pullNumberSchema = z
  .string()
  .regex(/^[1-9]\d{0,8}$/, 'must be the number of a pull request')
  .transform(Number);

const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > RELATIVE_PATH_MAX_LENGTH) return false;
  if (path.startsWith('/')) return false;
  if (path.includes('\\')) return false;
  if (WINDOWS_DRIVE_PATTERN.test(path)) return false;
  if (hasControlCharacter(path)) return false;

  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return false;
  }

  return true;
}

/**
 * A safe repository-relative file path: non-empty, no `.`/`..` segments, no
 * leading `/`, no backslashes, no Windows drive prefix, and no NUL/control
 * bytes.
 */
export const safeRelativePathSchema = z
  .string()
  .refine(
    isSafeRelativePath,
    'path must be a safe repository-relative path (no traversal, absolute, backslash, or control characters)',
  );

export { isSafeRelativePath };
