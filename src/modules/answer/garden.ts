import type { ReactNode } from 'react';

/** One line of a list in an `Answer`, in words; the garden decides how it looks. */
export interface AnswerRow {
  readonly key: string;
  readonly name: string;
  /** A second, quieter line. */
  readonly under?: string;
  readonly value?: string;
  /** The graph node of the file the row is about, which lights up while a person points at it. */
  readonly nodeId?: string;
  /** The graph node whose petal colour the row has when it is about more than that file. */
  readonly petalOf?: string;
  /** How long a bar under the row is, in percent. */
  readonly share?: number;
  /** A row without this is only read. */
  readonly onUse?: () => void;
}

export interface AnswerRowList<Item> {
  readonly items: readonly Item[];
  /** Only called for the rows that are shown. */
  readonly rowOf: (item: Item) => AnswerRow;
  /** Rows shown before a person asks for more. */
  readonly first: number;
}

/**
 * What Bloom gives an `Answer` that stands beside its flowers (ADR 0013). With
 * it the tables become lists of petals, and files get the names they have in
 * the garden. Without it an `Answer` looks the way it does beside the graph.
 */
export interface AnswerGarden {
  /** The question above the `Answer` is gitg's own, so a heading would only repeat it. */
  readonly isTitled?: boolean;
  readonly rows: <Item>(list: AnswerRowList<Item>) => ReactNode;
  /** A file's name in the garden, unlike that of any other file. */
  readonly fileName: (nodeId: string) => string | undefined;
}

/** A `Community` has only a number, so in the garden it goes by its busiest file. */
export const communityName = (busiestFile: string): string => `Around ${busiestFile}`;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;
