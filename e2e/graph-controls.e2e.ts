import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * The `G2` graph controls against `mock/gitg`: search-and-jump with camera
 * flight, node-type and file-class filters, the Complexity `Overlay` and
 * Legend, camera buttons, Reset, and shared-link restoration from URL
 * search params with zero Ask requests. Expected counts and node keys come
 * from the graph API itself, so every assertion can go red on its own row.
 */

interface GraphApiNode {
  readonly key: string;
  readonly attributes: {
    readonly kind: string;
    readonly label: string;
    readonly fileClass?: string;
  };
}

async function graphNodes(
  request: APIRequestContext,
  analysisId: string,
): Promise<readonly GraphApiNode[]> {
  const response = await request.get(`/api/v1/analyses/${analysisId}/graph`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { graph: { nodes: GraphApiNode[] } };
  expect(body.graph.nodes.length).toBeGreaterThan(0);
  return body.graph.nodes;
}

function expectedVisible(
  nodes: readonly GraphApiNode[],
  kinds: readonly string[],
  fileClasses: readonly string[] = [],
): number {
  return nodes.filter((node) => {
    if (!kinds.includes(node.attributes.kind)) return false;
    if (
      node.attributes.kind === 'file' &&
      fileClasses.length > 0 &&
      !(node.attributes.fileClass !== undefined && fileClasses.includes(node.attributes.fileClass))
    ) {
      return false;
    }
    return true;
  }).length;
}

function nodeKey(nodes: readonly GraphApiNode[], label: string): string {
  const found = nodes.find(
    (node) => node.attributes.kind === 'file' && node.attributes.label === label,
  );
  if (found === undefined) throw new Error(`no file node labelled ${label}`);
  return found.key;
}

async function cameraState(page: Page): Promise<{ x: number; y: number; ratio: number } | null> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-graph-nodes] > div') as
      | (HTMLDivElement & {
          __gitgSigma?: { getCamera(): { x: number; y: number; ratio: number } };
        })
      | null;
    const camera = host?.__gitgSigma?.getCamera();
    return camera === undefined ? null : { x: camera.x, y: camera.y, ratio: camera.ratio };
  });
}

test.describe('graph controls', () => {
  test('search-and-jump flies to a file; folders, classes and reset reshape the graph', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    const nodes = await graphNodes(request, analysis.id);
    const appKey = nodeKey(nodes, 'App.tsx');
    const surface = page.locator('[data-graph-nodes]');

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(surface).toBeVisible();
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file', 'folder'], ['entry', 'source'])),
    );
    await expect(page.getByRole('button', { name: 'Focus selection' })).toBeDisabled();

    // Let the bounded worker settle so the flight target stands still.
    await page.waitForTimeout(2_000);

    await page.getByLabel('Search files, packages and folders').fill('App.tsx');
    await page.getByRole('option', { name: /Fly to App\.tsx/ }).click();
    await expect(surface).toHaveAttribute('data-selected-node', appKey);
    await expect(page).toHaveURL(/node=/);
    await expect(page.getByRole('button', { name: 'Focus selection' })).toBeEnabled();

    const flyDelta = async (): Promise<{ dx: number; dy: number } | null> =>
      page.evaluate((key) => {
        const host = document.querySelector('[data-graph-nodes] > div') as
          | (HTMLDivElement & {
              __gitgSigma?: {
                getCamera(): { x: number; y: number };
                getGraph(): {
                  hasNode(k: string): boolean;
                  getNodeAttributes(k: string): { x: number; y: number };
                };
                graphToFramedGraph(point: { x: number; y: number }): { x: number; y: number };
              };
            })
          | null;
        const sigma = host?.__gitgSigma;
        if (sigma === undefined || !sigma.getGraph().hasNode(key)) return null;
        const camera = sigma.getCamera();
        const framed = sigma.graphToFramedGraph(sigma.getGraph().getNodeAttributes(key));
        return { dx: Math.abs(camera.x - framed.x), dy: Math.abs(camera.y - framed.y) };
      }, appKey);
    await expect.poll(async () => (await flyDelta())?.dx).toBeLessThan(0.05);
    await expect.poll(async () => (await flyDelta())?.dy).toBeLessThan(0.05);

    // Zoom in shrinks the camera ratio; fit view restores the framing.
    const before = await cameraState(page);
    expect(before).not.toBeNull();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect
      .poll(async () => (await cameraState(page))?.ratio)
      .toBeLessThan(before?.ratio ?? 1);
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.getByRole('button', { name: 'Fit view' }).click();
    await page.getByRole('button', { name: 'Focus selection' }).click();

    await page.getByRole('button', { name: 'Filters' }).click();
    // Folders toggle off drops folder nodes (mock/gitg manifests live at repo root,
    // so it has folder nodes rather than package nodes); removing Entry narrows files to Source.
    await page.getByRole('button', { name: 'Folders', exact: true }).click();
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file'], ['entry', 'source'])),
    );
    expect(expectedVisible(nodes, ['file'], ['entry', 'source'])).toBeLessThan(
      expectedVisible(nodes, ['file', 'folder'], ['entry', 'source']),
    );
    await page.getByRole('button', { name: 'Entry', exact: true }).click();
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file'], ['source'])),
    );
    expect(expectedVisible(nodes, ['file'], ['source'])).toBeLessThan(
      expectedVisible(nodes, ['file'], ['entry', 'source']),
    );

    // Restore Entry via Show in graph, then enable Test so both kinds= and classes= are dirty before Reset view.
    await page.getByRole('button', { name: 'Filters' }).click();
    await expect(page.getByText('This node is hidden by the current filters.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Focus selection' })).toBeDisabled();
    await page.getByRole('button', { name: 'Show in graph' }).click();
    await expect(page.getByRole('button', { name: 'Focus selection' })).toBeEnabled();
    await expect(surface).toHaveAttribute('data-selected-node', appKey);
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file'], ['entry', 'source'])),
    );
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file'], ['entry', 'source', 'test'])),
    );
    expect(expectedVisible(nodes, ['file'], ['entry', 'source', 'test'])).toBeGreaterThan(
      expectedVisible(nodes, ['file'], ['entry', 'source']),
    );
    await expect(page).toHaveURL(/classes=/);
    await expect(page).toHaveURL(/kinds=/);
    await page.getByRole('button', { name: 'Filters' }).click();

    // Reset clears selection, filters and overlays, then refits.
    await page.getByRole('button', { name: 'Reset view' }).click();
    await expect(surface).toHaveAttribute('data-selected-node', '');
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file', 'folder'], ['entry', 'source'])),
    );
    await expect(page).not.toHaveURL(/node=/);
    await expect(page).not.toHaveURL(/kinds=/);
    await expect(page).not.toHaveURL(/classes=/);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('complexity overlay, legend, and shared-link reload restore state without asking', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    const nodes = await graphNodes(request, analysis.id);
    const apiKey = nodeKey(nodes, 'api.ts');
    const askHits: string[] = [];
    page.on('request', (req) => {
      // Only a question sent to the server: the script of the Ask rail has "ask" in its name too.
      if (new URL(req.url()).pathname.endsWith('/ask')) askHits.push(req.url());
    });
    const surface = page.locator('[data-graph-nodes]');

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(surface).toBeVisible();

    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByRole('button', { name: 'Color by complexity' }).click();
    await expect(page).toHaveURL(/colorBy=complexity/);
    await page.getByRole('button', { name: 'Size by complexity' }).click();
    await expect(page).toHaveURL(/sizeBy=complexity/);
    await expect(page.getByRole('button', { name: 'Color by complexity' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.getByRole('button', { name: 'Legend' }).click();
    const legend = page.getByRole('region', { name: 'Graph legend' });
    await expect(legend).toBeVisible();
    await expect(legend).toContainText('Node color');
    await expect(legend).toContainText('Imports');
    await expect(legend).toContainText('Package dependency');
    await expect(legend).toContainText('Contains');
    await expect(page.getByRole('button', { name: 'Legend' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    // A shared link restores selection, overlay and kinds on a cold load,
    // and restoring it never fires an Ask request.
    const shared = `/analyses/${analysis.id}?node=${encodeURIComponent(apiKey)}&colorBy=complexity&kinds=file,package,folder&classes=source`;
    await page.goto(shared);
    await expect(surface).toBeVisible();
    await expect(surface).toHaveAttribute('data-selected-node', apiKey);
    await page.getByRole('button', { name: 'Filters' }).click();
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file', 'package', 'folder'], ['source'])),
    );
    await expect(page.getByRole('button', { name: 'Color by complexity' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Packages', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Folders', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Entry', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await page
      .getByRole('region', { name: 'Graph filters' })
      .getByRole('button', { name: 'Reset all' })
      .click();
    await expect(page.getByRole('button', { name: 'Packages', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(page.getByRole('button', { name: 'Folders', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Entry', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Color by complexity' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(surface).toHaveAttribute(
      'data-graph-nodes',
      String(expectedVisible(nodes, ['file', 'folder'], ['entry', 'source'])),
    );
    await expect(page).not.toHaveURL(/classes=/);
    await expect(page).not.toHaveURL(/kinds=/);
    await expect(surface).toHaveAttribute('data-selected-node', apiKey);
    await page.waitForTimeout(500);
    expect(askHits).toEqual([]);
  });
});
