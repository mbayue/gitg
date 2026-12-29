import type { LibraryJSONSchema } from '@openuidev/lang-core';
import { createAnswerCheck } from '@shared/answer-check';
import { answerLibrarySpec } from '@shared/answer-library.spec';

/** The shared blank-answer check, bound to the committed library spec. */
export const checkAnswerProgram = createAnswerCheck(
  // The committed schema is generated JSON; the parser's type is that same wire shape.
  answerLibrarySpec.schema as unknown as LibraryJSONSchema,
  answerLibrarySpec.root,
);
