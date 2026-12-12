import type { PromptOptions } from '@openuidev/lang-core';

/** One component signature as the OpenUI prompt shows it. */
export interface AnswerComponentSpec {
  readonly signature: string;
  readonly description: string;
}

/**
 * The committed `Answer` library spec the server prompts from. It is generated
 * from `src/modules/answer/library.tsx`; the server never imports browser code.
 */
export interface AnswerLibrarySpec {
  readonly id?: string;
  readonly root: string;
  readonly components: Readonly<Record<string, AnswerComponentSpec>>;
  readonly componentGroups?: readonly unknown[];
  readonly schema: Readonly<Record<string, unknown>>;
  readonly promptOptions: PromptOptions;
}
