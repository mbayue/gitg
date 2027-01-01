import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * Node Inspector & instant zero-model-call exploration (Spec #67 slice #70)
 * against `mock/gitg`: clicking a canvas node opens the inspector with
 * deterministic facts, neighbor clicks re-select instantly, the local
 * actions (`Trace blast radius`, `Focus community`, `Who depends on this?`)
 * only move `data-focused-nodes`, and Escape / empty-canvas clicks clear
 * everything — all with zero `POST .../ask` requests. Expected slices are
 * recomputed from the stored graph the API serves, so every assertion is
 * tied to data the test read itself.
 */

interface FixtureNode {
  readonly key: string;
  readonly attributes: {
    readonly kind: string;
    readonly path: string;
    readonly label: string;
    readonly fileClass?: string;
    readonly community?: number;
    readonly metrics?: { readonly loc: number; readonly exportCount: number };
  };
}

interface FixtureEdge {
  readonly source: string;
  readonly target: string;
  readonly attributes: { readonly type: string };
}

interface FixtureGraph {
  readonly nodes: readonly FixtureNode[];
  readonly edges: readonly FixtureEdge[];
}

async function fetchGraph(request: APIRequestContext, analysisId: string): Promise<FixtureGraph> {
  const response = await request.get(`/api/v1/analyses/${analysisId}/graph`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { graph: FixtureGraph };
  return body.graph;
}

function mustNode(graph: FixtureGraph, key: string): FixtureNode {
  const found = graph.nodes.find((candidate) => candidate.key === key);
  if (found === undefined) throw new Error(`missing node ${key}`);
  return found;
}

/** Reverse-`imports` closure from the contained seeds (mirrors `blastRadiusIds`). */
function expectedBlastRadius(graph: FixtureGraph, seedKey: string): string[] {
  const contained = new Set<string>([seedKey]);
  const queue = [seedKey];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) break;
    for (const edge of graph.edges) {
      if (edge.attributes.type === 'contains' && edge.source === current) {
        if (!contained.has(edge.target)) {
          contained.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
  }
  const found = new Set(contained);
  let frontier = [...contained];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const edge of graph.edges) {
        if (edge.attributes.type === 'imports' && edge.target === current) {
          if (!found.has(edge.source)) {
            found.add(edge.source);
            next.push(edge.source);
          }
        }
      }
    }
    frontier = next;
  }
  return [...found].sort();
}

function expectedDependents(graph: FixtureGraph, key: string): string[] {
  const ids = new Set<string>([key]);
  for (const edge of graph.edges) {
    if (
      edge.target === key &&
      (edge.attributes.type === 'imports' || edge.attributes.type === 'depends_on')
    ) {
      ids.add(edge.source);
    }
  }
  return [...ids].sort();
}

function expectedCommunity(graph: FixtureGraph, key: string): string[] | null {
  const community = mustNode(graph, key).attributes.community;
  if (community === undefined) return null;
  return graph.nodes
    .filter((node) => node.attributes.kind === 'file' && node.attributes.community === community)
    .map((node) => node.key)
    .sort();
}

function expectedConnectionCounts(
  graph: FixtureGraph,
  key: string,
): { readonly incoming: number; readonly outgoing: number } {
  const known = new Set(graph.nodes.map((node) => node.key));
  const incoming = new Set<string>();
  const outgoing = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.attributes.type === 'contains') continue;
    if (edge.target === key && known.has(edge.source)) {
      incoming.add(`${edge.source}:${edge.attributes.type}`);
    }
    if (edge.source === key && known.has(edge.target)) {
      outgoing.add(`${edge.target}:${edge.attributes.type}`);
    }
  }
  return { incoming: incoming.size, outgoing: outgoing.size };
}

/** Viewport position of the largest file node, via the mounted Sigma instance. */
async function largestFileNodePosition(
  page: Page,
): Promise<{ key: string; x: number; y: number } | null> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-graph-nodes] > div') as
      | (HTMLDivElement & { __gitgSigma?: unknown })
      | null;
    const sigma = host?.__gitgSigma as
      | {
          getGraph: () => {
            nodes: () => string[];
            getNodeAttribute: (key: string, attr: string) => unknown;
          };
          getNodeDisplayData: (key: string) => { size?: number; visibility?: string } | undefined;
          graphToViewport: (point: { x: number; y: number }) => { x: number; y: number };
        }
      | undefined;
    if (sigma === undefined) return null;
    const display = sigma.getGraph();
    const stageWidth = host?.clientWidth ?? 0;
    const stageHeight = host?.clientHeight ?? 0;
    let best: { key: string; x: number; y: number; size: number } | null = null;
    let fallback: { key: string; x: number; y: number; size: number } | null = null;
    for (const key of display.nodes()) {
      if (display.getNodeAttribute(key, 'kind') !== 'file') continue;
      const displayData = sigma.getNodeDisplayData(key);
      if (displayData === undefined || displayData.visibility === 'hidden') continue;
      const size = displayData.size ?? 0;
      const point = sigma.graphToViewport({
        x: Number(display.getNodeAttribute(key, 'x')),
        y: Number(display.getNodeAttribute(key, 'y')),
      });
      if (fallback === null || size > fallback.size) {
        fallback = { key, x: point.x, y: point.y, size };
      }
      // After a camera flight the largest node overall may sit offscreen;
      // only a point inside the stage can actually be clicked.
      if (point.x < 0 || point.y < 0 || point.x > stageWidth || point.y > stageHeight) continue;
      if (best === null || size > best.size) {
        best = { key, x: point.x, y: point.y, size };
      }
    }
    const picked = best ?? fallback;
    return picked === null ? null : { key: picked.key, x: picked.x, y: picked.y };
  });
}

/**
 * Clicks the largest file node, recomputing its position per attempt: the
 * layout settles and the selection camera flight moves nodes, so a single
 * stale point can miss (same retry shape as `graph.e2e.ts`).
 */
async function clickLargestFileNode(page: Page): Promise<string> {
  let lastKey = '';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.waitForTimeout(1_500);
    const target = await largestFileNodePosition(page);
    expect(target).not.toBeNull();
    if (target === null) continue;
    lastKey = target.key;
    await page.locator('canvas.sigma-stage').scrollIntoViewIfNeeded();
    const box = await page.locator('canvas.sigma-stage').boundingBox();
    expect(box).not.toBeNull();
    if (box === null) continue;
    await page.mouse.click(box.x + target.x, box.y + target.y);
    await page.waitForTimeout(400);
    const selected =
      (await page.locator('[data-graph-nodes]').getAttribute('data-selected-node')) ?? '';
    if (selected === target.key) return target.key;
    lastKey = selected;
  }
  throw new Error(`canvas node click never selected the target (last: ${lastKey})`);
}

test.describe('node inspector', () => {
  test('explores locally with zero Ask requests and clears cleanly', async ({ page, request }) => {
    // Long journey: two live-canvas picks (each waits out the layout settle)
    // plus the full local-action sequence; 60s is tight under shared load.
    test.setTimeout(180_000);
    const analysis = await analyzeMockRepository(request);
    const graph = await fetchGraph(request, analysis.id);

    let askPosts = 0;
    page.on('request', (outgoing) => {
      const url = new URL(outgoing.url());
      if (outgoing.method() === 'POST' && url.pathname.endsWith('/ask')) askPosts += 1;
    });

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();
    expect(
      Number(await page.locator('[data-graph-nodes]').getAttribute('data-graph-nodes')),
    ).toBeGreaterThan(0);

    // Click a real canvas node: the inspector opens immediately, model-free.
    const selectedKey = await clickLargestFileNode(page);
    const selected = mustNode(graph, selectedKey);
    const inspector = page.getByRole('region', { name: 'Node inspector' });
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole('heading', { name: selected.attributes.label })).toBeVisible();
    await expect(inspector.getByText(selected.attributes.path).first()).toBeVisible();
    await expect(inspector.getByText('File', { exact: true }).first()).toBeVisible();
    if (selected.attributes.metrics !== undefined) {
      await expect(inspector.getByText('Lines', { exact: true })).toBeVisible();
      await expect(
        inspector.getByText(String(selected.attributes.metrics.loc), { exact: true }),
      ).toBeVisible();
      // The export count from the stored metrics, beside the import counts.
      const exportsCell = inspector
        .locator('div', { has: page.getByText('Exports', { exact: true }) })
        .last();
      await expect(exportsCell).toBeVisible();
      await expect(exportsCell).toContainText(String(selected.attributes.metrics.exportCount));
    }
    const communityIds = expectedCommunity(graph, selectedKey);
    if (communityIds !== null) {
      await expect(
        inspector.getByText(new RegExp(`Community ${selected.attributes.community}`)),
      ).toBeVisible();
    }
    await expect(inspector.getByRole('button', { name: 'Trace blast radius' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Who depends on this?' })).toBeVisible();
    const counts = expectedConnectionCounts(graph, selectedKey);
    await expect(
      inspector.getByRole('heading', { name: new RegExp(`^Imported by\\s*${counts.incoming}$`) }),
    ).toBeVisible();
    await expect(
      inspector.getByRole('heading', { name: new RegExp(`^Imports\\s*${counts.outgoing}$`) }),
    ).toBeVisible();
    expect(askPosts).toBe(0);

    // Click a neighbor in a connection list: selection switches, still zero Ask.
    const outgoingEdge = graph.edges.find(
      (edge) =>
        edge.source === selectedKey &&
        (edge.attributes.type === 'imports' || edge.attributes.type === 'depends_on'),
    );
    const incomingEdge = graph.edges.find(
      (edge) =>
        edge.target === selectedKey &&
        (edge.attributes.type === 'imports' || edge.attributes.type === 'depends_on'),
    );
    const neighborEdge = outgoingEdge ?? incomingEdge;
    expect(neighborEdge).toBeDefined();
    if (neighborEdge !== undefined) {
      const neighborKey = outgoingEdge !== undefined ? neighborEdge.target : neighborEdge.source;
      const neighbor = mustNode(graph, neighborKey);
      await inspector
        .getByRole('button')
        .and(
          inspector.getByTitle(neighbor.attributes.path || neighbor.attributes.label, {
            exact: true,
          }),
        )
        .first()
        .click();
      await expect(page.locator('[data-graph-nodes]')).toHaveAttribute(
        'data-selected-node',
        neighborKey,
      );
      await expect(
        inspector.getByRole('heading', { name: neighbor.attributes.label }),
      ).toBeVisible();
      expect(askPosts).toBe(0);

      // One-tap local actions reshape only the focused slice.
      await inspector.getByRole('button', { name: 'Trace blast radius' }).click();
      await expect(page.locator('[data-graph-nodes]')).toHaveAttribute(
        'data-focused-nodes',
        expectedBlastRadius(graph, neighborKey).join(','),
      );

      await inspector.getByRole('button', { name: 'Who depends on this?' }).click();
      await expect(page.locator('[data-graph-nodes]')).toHaveAttribute(
        'data-focused-nodes',
        expectedDependents(graph, neighborKey).join(','),
      );

      const neighborCommunity = expectedCommunity(graph, neighborKey);
      const focusCommunity = inspector.getByRole('button', { name: 'Focus community' });
      if (neighborCommunity !== null) {
        await expect(focusCommunity).toBeVisible();
        await focusCommunity.click();
        await expect(page.locator('[data-graph-nodes]')).toHaveAttribute(
          'data-focused-nodes',
          neighborCommunity.join(','),
        );
      }
      expect(askPosts).toBe(0);
    }

    // Escape clears selection and focus and closes the inspector.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', '');
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-focused-nodes', '');
    await expect(inspector).toBeHidden();
    expect(askPosts).toBe(0);

    // Reselect, then an empty-canvas click clears the same way.
    await clickLargestFileNode(page);
    await expect(inspector).toBeVisible();
    await page.locator('canvas.sigma-stage').scrollIntoViewIfNeeded();
    const stageBox = await page.locator('canvas.sigma-stage').boundingBox();
    expect(stageBox).not.toBeNull();
    if (stageBox !== null) {
      await page.mouse.click(stageBox.x + 12, stageBox.y + 12);
    }
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', '');
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-focused-nodes', '');
    await expect(inspector).toBeHidden();
    expect(askPosts).toBe(0);
  });
});
