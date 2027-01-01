import type { AnswerGarden, AnswerRow } from '@/modules/answer';

/** One row a test can read back with {@link rowsOf}. */
function Row({ row }: { readonly row: AnswerRow }) {
  const words = [row.name, row.under, row.value].filter((word) => word !== undefined).join(' | ');
  return (
    <li data-node={row.nodeId} data-petal={row.petalOf} data-share={row.share}>
      {row.onUse === undefined ? words : <button type="button">{words}</button>}
    </li>
  );
}

/** The plainest garden: its rows are a list, and files keep the names of the graph. */
export const GARDEN: AnswerGarden = {
  fileName: () => undefined,
  rows: ({ items, rowOf, first }) => (
    <>
      <ul>
        {items.slice(0, first).map((item) => {
          const row = rowOf(item);
          return <Row key={row.key} row={row} />;
        })}
      </ul>
      {items.length > first && <p>Show all {items.length}</p>}
    </>
  ),
};

/** The words of each row: its name, the line under it and its value. */
export function rowsOf(html: string): string[] {
  return [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((match) =>
    (match[1] ?? '').replace(/<[^>]+>/g, ''),
  );
}
