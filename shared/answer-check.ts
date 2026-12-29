import { createParser, isElementNode, type LibraryJSONSchema } from '@openuidev/lang-core';

/**
 * Decides whether a finished `Answer program` shows the person anything.
 *
 * The renderer is permissive on purpose: prose, an unknown component or a
 * label that breaks the no-digits rule simply disappears. Without this check
 * the person sees a blank space and the server keeps the blank for a day, so
 * the browser and the server ask the same question of the same program here.
 */

/** Model-written text never holds a digit: it would look like a stated fact (ADR 0009). */
export const LABEL_WITHOUT_DIGITS = /^[^0-9]*$/;

/** The longest `Heading`. */
export const MAX_HEADING_LENGTH = 120;

/** The longest `Note`: a sentence or two, so an honest "cannot answer" is not cut. */
export const MAX_NOTE_LENGTH = 240;

/** Components that only frame an answer; a program with nothing else says nothing. */
const FRAMING_COMPONENTS: ReadonlySet<string> = new Set(['Heading', 'FollowUps']);

export interface AnswerCheck {
  /** At least one component beyond the framing would appear on screen. */
  readonly usable: boolean;
  /**
   * Usable, and nothing the program asked for was dropped (an unknown
   * component, a wrong value, a reference the stream never defined).
   */
  readonly complete: boolean;
  /** The component names directly under the root, in order. */
  readonly components: readonly string[];
}

const NOTHING: AnswerCheck = { usable: false, complete: false, components: [] };

function isReadableNote(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    text.trim().length > 0 &&
    text.length <= MAX_NOTE_LENGTH &&
    LABEL_WITHOUT_DIGITS.test(text)
  );
}

/** Builds the check for one component library, given its JSON schema and root component. */
export function createAnswerCheck(
  schema: LibraryJSONSchema,
  root: string,
): (program: string) => AnswerCheck {
  const parser = createParser(schema, root);

  return (program) => {
    const result = parser.parse(program);
    const children: unknown = result.root?.props.children;
    if (!Array.isArray(children)) return NOTHING;

    const components: string[] = [];
    let usable = false;
    let dropped = false;
    for (const child of children) {
      if (child === null || child === undefined) continue;
      if (!isElementNode(child)) {
        // An expression is only known once it runs, so it may show something:
        // never call it blank, and never call the program complete either.
        usable = true;
        dropped = true;
        continue;
      }
      components.push(child.typeName);
      if (FRAMING_COMPONENTS.has(child.typeName)) continue;
      if (child.typeName === 'Note' && !isReadableNote(child.props.text)) {
        dropped = true;
        continue;
      }
      // A `FilterBy` narrows a table; alone it has nothing to narrow.
      if (child.typeName !== 'FilterBy') usable = true;
    }

    const complete =
      usable &&
      !dropped &&
      !result.meta.incomplete &&
      result.meta.errors.length === 0 &&
      result.meta.unresolved.length === 0;
    return { usable, complete, components };
  };
}
