import { z } from 'zod';

/** The maximum length of a `Question` after trimming, in UTF-16 code units. */
const ASK_MAX_QUESTION_LENGTH = 300;

/**
 * Control characters (C0, DEL and C1) and the Unicode line separators would let
 * a question forge line breaks or structure inside the delimited prompt block.
 */
const DISALLOWED_CHARACTERS = /[\p{Cc}\u2028\u2029]/u;

/**
 * One visitor `Question` as the route accepts it: trimmed, non-empty, at most
 * `ASK_MAX_QUESTION_LENGTH` characters, and free of control characters.
 */
export const askQuestionSchema = z
  .string()
  .trim()
  .min(1, 'Ask a question.')
  .max(ASK_MAX_QUESTION_LENGTH, `Ask a question of at most ${ASK_MAX_QUESTION_LENGTH} characters.`)
  .refine((question) => !DISALLOWED_CHARACTERS.test(question), {
    message: 'A question cannot contain control characters.',
  });

/** The cache and prompt form of a question: trimmed, inner whitespace collapsed. */
export function normalizeQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ');
}
