import { MAX_PREVIOUS_PROGRAM_LENGTH, MAX_QUESTION_LENGTH } from '@shared/ask-limits';
import { z } from 'zod';
import { checkAnswerProgram } from './answer-check';

/**
 * Control characters (C0, DEL and C1) and the Unicode line separators would let
 * a question forge line breaks or structure inside the delimited prompt block.
 */
const DISALLOWED_CHARACTERS = /[\p{Cc}\u2028\u2029]/u;

/**
 * One visitor `Question` as the route accepts it: trimmed, non-empty, at most
 * `MAX_QUESTION_LENGTH` characters (shared with the browser input), and free
 * of control characters.
 */
export const askQuestionSchema = z
  .string()
  .trim()
  .min(1, 'Ask a question.')
  .max(MAX_QUESTION_LENGTH, `Ask a question of at most ${MAX_QUESTION_LENGTH} characters.`)
  .refine((question) => !DISALLOWED_CHARACTERS.test(question), {
    message: 'A question cannot contain control characters.',
  });

/** The same rule for a program, whose statements are separated by line feeds. */
const DISALLOWED_PROGRAM_CHARACTERS = /[^\P{Cc}\n]|[\u2028\u2029]/u;

/**
 * The earlier `Question` and `Answer program` a follow-up refines. The browser
 * holds them, so they are visitor input: a program must parse as a usable
 * `Answer` of this library before it can reach the model.
 */
export const askPreviousSchema = z.object({
  question: askQuestionSchema,
  program: z
    .string()
    .max(MAX_PREVIOUS_PROGRAM_LENGTH, 'The previous answer is too long to follow up on.')
    .refine((program) => !DISALLOWED_PROGRAM_CHARACTERS.test(program), {
      message: 'The previous answer cannot contain control characters.',
    })
    .refine((program) => checkAnswerProgram(program).usable, {
      message: 'The previous answer is not an Answer program.',
    }),
});

export type AskPrevious = z.infer<typeof askPreviousSchema>;

/** The cache and prompt form of a question: trimmed, inner whitespace collapsed. */
export function normalizeQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ');
}
