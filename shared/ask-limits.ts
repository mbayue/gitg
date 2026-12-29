/**
 * Ask limits shared by the server route schema and the browser input, so the
 * two cannot drift apart.
 */

/** The maximum length of a `Question` after trimming, in UTF-16 code units. */
export const MAX_QUESTION_LENGTH = 300;

/**
 * The maximum length of the earlier `Answer program` a follow-up may carry.
 * Comfortably above what the provider's output-token limit lets a model write.
 */
export const MAX_PREVIOUS_PROGRAM_LENGTH = 6_000;
