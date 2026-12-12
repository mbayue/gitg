import type { ReactNode } from 'react';
import type { WorldIsland, WorldView } from '@/api/contracts';
import { useAnswerFacts } from './facts';
import { EmptyState, MissingAnalysis } from './parts';

/**
 * The World cards: `IslandTable` and `BridgeTable` read the `World` the answer
 * is staged on through {@link useAnswerFacts}, never from the model. They are
 * the first working versions; ticket #63 owns their final template chips.
 */

/** Finds an Island by its key, label or path, case-insensitively. */
export function findIsland(world: WorldView, name: string): WorldIsland | undefined {
  const wanted = name.trim().toLowerCase();
  if (wanted.length === 0) return undefined;
  return (
    world.islands.find((island) => island.key.toLowerCase() === wanted) ??
    world.islands.find((island) => island.label.toLowerCase() === wanted) ??
    world.islands.find((island) => island.path.toLowerCase() === wanted) ??
    world.islands.find((island) => island.label.toLowerCase().includes(wanted))
  );
}

function CountRow({ label, value }: { readonly label: string; readonly value: number }): ReactNode {
  return (
    <tr>
      <td className="border-[var(--card-line)] border-b py-2 pr-3 [overflow-wrap:anywhere]">
        {label}
      </td>
      <td className="border-[var(--card-line)] border-b py-2 text-right tabular-nums">
        {value.toLocaleString()}
      </td>
    </tr>
  );
}

/** `IslandTable` — every Island with its file count, or one Island's sub-folders. */
export function IslandTableView({
  island,
  limit,
}: {
  readonly island?: string | undefined;
  readonly limit?: number | undefined;
}): ReactNode {
  const facts = useAnswerFacts();
  if (facts === null) return <MissingAnalysis />;
  const world = facts.world;
  if (world === null) return <EmptyState>This answer is not staged on a World.</EmptyState>;

  if (island !== undefined) {
    const found = findIsland(world, island);
    if (found === undefined) return <EmptyState>That island is not in this world.</EmptyState>;
    if (found.subfolders.length === 0) {
      return <EmptyState>{found.label} has no sub-folders to show.</EmptyState>;
    }
    return (
      <section aria-label={`Sub-folders of ${found.label}`}>
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="text-[var(--card-muted)]">
              <th scope="col" className="border-[var(--card-line)] border-b py-2 pr-3 font-medium">
                Folder
              </th>
              <th
                scope="col"
                className="border-[var(--card-line)] border-b py-2 text-right font-medium"
              >
                Files
              </th>
            </tr>
          </thead>
          <tbody>
            {found.subfolders.map((folder) => (
              <CountRow key={folder.path} label={folder.path} value={folder.files} />
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  const rows = world.islands.slice(0, Math.max(1, Math.min(limit ?? 10, 12)));
  return (
    <section aria-label="Islands">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="text-[var(--card-muted)]">
            <th scope="col" className="border-[var(--card-line)] border-b py-2 pr-3 font-medium">
              Island
            </th>
            <th
              scope="col"
              className="border-[var(--card-line)] border-b py-2 text-right font-medium"
            >
              Files
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((entry) => (
            <CountRow key={entry.key} label={entry.label} value={entry.files} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** `BridgeTable` — the Islands joined to one Island, or every bridge. */
export function BridgeTableView({
  island,
  direction = 'both',
}: {
  readonly island?: string | undefined;
  readonly direction?: 'in' | 'out' | 'both' | undefined;
}): ReactNode {
  const facts = useAnswerFacts();
  if (facts === null) return <MissingAnalysis />;
  const world = facts.world;
  if (world === null) return <EmptyState>This answer is not staged on a World.</EmptyState>;

  let bridges = world.bridges;
  let title = 'Bridges';
  if (island !== undefined) {
    const found = findIsland(world, island);
    if (found === undefined) return <EmptyState>That island is not in this world.</EmptyState>;
    title = `Bridges of ${found.label}`;
    bridges = bridges.filter(
      (bridge) =>
        ((direction === 'both' || direction === 'in') && bridge.to === found.key) ||
        ((direction === 'both' || direction === 'out') && bridge.from === found.key),
    );
  }

  if (bridges.length === 0) {
    return <EmptyState>No bridges connect this island.</EmptyState>;
  }

  const labels = new Map(world.islands.map((entry) => [entry.key, entry.label]));
  return (
    <section aria-label={title}>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="text-[var(--card-muted)]">
            <th scope="col" className="border-[var(--card-line)] border-b py-2 pr-3 font-medium">
              From
            </th>
            <th scope="col" className="border-[var(--card-line)] border-b py-2 pr-3 font-medium">
              To
            </th>
            <th
              scope="col"
              className="border-[var(--card-line)] border-b py-2 text-right font-medium"
            >
              Weight
            </th>
          </tr>
        </thead>
        <tbody>
          {bridges.slice(0, 12).map((bridge) => (
            <tr key={`${bridge.from}\u0000${bridge.to}`}>
              <td className="border-[var(--card-line)] border-b py-2 pr-3 [overflow-wrap:anywhere]">
                {labels.get(bridge.from) ?? bridge.from}
              </td>
              <td className="border-[var(--card-line)] border-b py-2 pr-3 [overflow-wrap:anywhere]">
                {labels.get(bridge.to) ?? bridge.to}
              </td>
              <td className="border-[var(--card-line)] border-b py-2 text-right tabular-nums">
                {bridge.weight.toLocaleString()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
