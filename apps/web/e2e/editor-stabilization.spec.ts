import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { CanvasLayout, WorkflowDefinition } from '../src/api/types';

const screenshots = process.env['RESUMABLE_OP02C_SCREENSHOT_DIR'];

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

async function setupWorkspace(page: Page) {
  const register = await page.request.post('/api/v1/auth/register', {
    data: {
      email: `canvas-${crypto.randomUUID()}@example.invalid`,
      password: 'Disposable-Test-Fixture-123!',
      displayName: 'Editor regression',
    },
  });
  expect(register.ok()).toBe(true);
  const { csrfToken } = await register.json();
  const headers = { 'x-csrf-token': csrfToken };
  const workspace = await page.request.post('/api/v1/workspaces', {
    headers,
    data: { name: 'Canvas regression' },
  });
  expect(workspace.ok()).toBe(true);
  const { id } = await workspace.json();
  return { id, headers };
}

async function createWorkflow(
  page: Page,
  workspace: Awaited<ReturnType<typeof setupWorkspace>>,
  name: string,
  definition?: WorkflowDefinition,
  layout: CanvasLayout = {},
) {
  const create = await page.request.post(`/api/v1/workspaces/${workspace.id}/workflows`, {
    headers: workspace.headers,
    data: { name },
  });
  expect(create.ok()).toBe(true);
  const { id } = await create.json();
  const path = `/w/${workspace.id}/workflows/${id}`;
  const apiPath = `/api/v1/workspaces/${workspace.id}/workflows/${id}`;
  if (definition) {
    const saved = await page.request.put(`${apiPath}/draft`, {
      headers: workspace.headers,
      data: { definition, layout, sourceVersion: null, expectedRevision: 0 },
    });
    expect(saved.ok()).toBe(true);
  }
  return { path, apiPath };
}

async function expectFitted(page: Page, nodes: number, edges: number) {
  const flow = page.getByRole('region', { name: 'Workflow canvas' }).locator('.react-flow');
  await expect(flow.locator('.react-flow__node')).toHaveCount(nodes);
  await expect(flow.locator('.react-flow__edge')).toHaveCount(edges);
  await expect
    .poll(() =>
      flow.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const visible = (item: Element) => {
          const rect = item.getBoundingClientRect();
          return (
            getComputedStyle(item).visibility === 'visible' &&
            (rect.width > 0 || rect.height > 0) &&
            rect.left >= bounds.left - 1 &&
            rect.top >= bounds.top - 1 &&
            rect.right <= bounds.right + 1 &&
            rect.bottom <= bounds.bottom + 1
          );
        };
        return [
          [...element.querySelectorAll('.react-flow__node')].filter(visible).length,
          [...element.querySelectorAll('.react-flow__edge-path')].filter(visible).length,
        ];
      }),
    )
    .toEqual([nodes, edges]);
}

const article: WorkflowDefinition = {
  schemaVersion: '1',
  nodes: [
    {
      id: 'review',
      type: 'llm',
      config: { model: 'simulated-basic', prompt: 'Review draft' },
      outputs: ['result'],
    },
    {
      id: 'rewrite',
      type: 'llm',
      config: { model: 'simulated-basic', prompt: 'Rewrite draft' },
      dependencies: ['review'],
    },
    { id: 'approve', type: 'human_approval', config: {}, dependencies: ['rewrite'] },
    { id: 'report', type: 'transform', config: {}, dependencies: ['approve'] },
  ],
};

for (const width of [1440, 390]) {
  test(`restores, switches and fits canonical canvases repeatedly at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    const workspace = await setupWorkspace(page);
    const empty = await createWorkflow(page, workspace, 'Empty workflow');
    const saved = await createWorkflow(page, workspace, 'Saved article graph', article, {
      report: { x: 1900, y: 880 },
    });
    await createWorkflow(page, workspace, 'Large graph', {
      schemaVersion: '1',
      nodes: Array.from({ length: 100 }, (_, index) => ({
        id: `node_${index}`,
        type: 'transform',
        config: {},
        ...(index > 0 ? { dependencies: [`node_${index - 1}`] } : {}),
      })),
    });

    await page.goto(`${empty.path}/edit`);
    await expectFitted(page, 1, 0);
    const openWorkflow = async (name: string) => {
      if (width === 390) await page.getByText('Workspace navigation', { exact: true }).click();
      await page.getByRole('link', { name: 'Workflows', exact: true }).click();
      await page.getByRole('link', { name: new RegExp(name) }).click();
      await page.getByRole('link', { name: 'Open visual editor' }).click();
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      await openWorkflow('Saved article graph');
      await expectFitted(page, 5, 3);
      await page.reload();
      await expectFitted(page, 5, 3);
      await page.getByRole('link', { name: 'Back to workflow' }).click();
      await page.getByRole('link', { name: 'Open visual editor' }).click();
      await expectFitted(page, 5, 3);
      await node(page, 'report').focus();
      await expectFitted(page, 5, 3);
      await openWorkflow('Empty workflow');
      await expectFitted(page, 1, 0);
    }
    await openWorkflow('Saved article graph');
    await expectFitted(page, 5, 3);
    const viewport = page
      .getByRole('region', { name: 'Workflow canvas' })
      .locator('.react-flow__viewport');
    const beforeLayout = await viewport.getAttribute('style');
    await button(page, 'Auto-layout').click();
    await expectFitted(page, 5, 3);
    await expect.poll(() => viewport.getAttribute('style')).not.toBe(beforeLayout);
    const fitted = await viewport.getAttribute('style');
    await button(page, 'Zoom In').click();
    await expect.poll(() => viewport.getAttribute('style')).not.toBe(fitted);
    await button(page, 'Fit View').click();
    await expectFitted(page, 5, 3);
    await expect.poll(() => viewport.getAttribute('style')).toBe(fitted);
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
    const draft = await (await page.request.get(`${saved.apiPath}/draft`)).json();
    expect(draft.draft.layout.report).toEqual({ x: 960, y: 0 });
    expect(draft.draft.definition).toEqual(article);
    if (screenshots)
      await page.getByRole('region', { name: 'Workflow canvas' }).screenshot({
        path: join(screenshots, `restored-canvas-${width}.png`),
      });

    await openWorkflow('Large graph');
    await expectFitted(page, 101, 99);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.reload();
    await expectFitted(page, 101, 99);
    await button(page, 'Auto-layout').click();
    await button(page, 'Fit View').click();
    await expectFitted(page, 101, 99);
  });
}

test('renames dependencies and mappings, duplicates a node, and executes the reopened draft', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const workspace = await setupWorkspace(page);
  const workflow = await createWorkflow(
    page,
    workspace,
    'Rename and duplicate',
    {
      schemaVersion: '1',
      nodes: [
        article.nodes[0]!,
        {
          id: 'report',
          type: 'transform',
          config: { description: 'Forward review result' },
          dependencies: ['review'],
          inputs: { forwarded: '$nodes.review.outputs.result' },
          outputs: ['forwarded'],
        },
      ],
    },
    { review: { x: 240, y: 42 }, report: { x: 510, y: 42 } },
  );
  await page.goto(`${workflow.path}/edit`);
  await expectFitted(page, 3, 1);
  await node(page, 'review').click();
  const identifier = page.getByLabel('Node ID', { exact: true });
  for (const [id, error] of [
    ['report', 'A node already uses this identifier.'],
    ['1invalid', 'Enter a valid node identifier.'],
  ] as const) {
    await identifier.fill(id);
    await identifier.press('Enter');
    await expect(page.getByRole('alert')).toHaveText(error);
    await expect(identifier).toHaveValue('review');
  }
  await identifier.fill('first-review');
  await identifier.press('Enter');
  await expect(node(page, 'first-review')).toBeVisible();
  await node(page, 'report').click();
  await expect(page.getByLabel('Source for forwarded')).toHaveValue(
    '$nodes.first-review.outputs.result',
  );
  await button(page, 'Duplicate node').click();
  await expectFitted(page, 4, 2);
  await expect(identifier).toHaveValue('report_copy');
  await button(page, 'Undo').click();
  await expect(node(page, 'report_copy')).toHaveCount(0);
  await button(page, 'Undo').click();
  await expect(node(page, 'review')).toBeVisible();
  await button(page, 'Redo').click();
  await button(page, 'Redo').click();
  await expectFitted(page, 4, 2);
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();

  await page.reload();
  await expectFitted(page, 4, 2);
  const envelope = await (await page.request.get(`${workflow.apiPath}/draft`)).json();
  expect(envelope.draft.layout).toMatchObject({ 'first-review': { x: 240, y: 42 } });
  expect(envelope.draft.layout.review).toBeUndefined();
  const original = envelope.draft.definition.nodes.find(
    ({ id }: { id: string }) => id === 'report',
  );
  const copy = envelope.draft.definition.nodes.find(
    ({ id }: { id: string }) => id === 'report_copy',
  );
  expect(copy).toEqual({ ...original, id: 'report_copy' });
  expect(original.dependencies).toEqual(['first-review']);
  expect(original.inputs).toEqual({ forwarded: '$nodes.first-review.outputs.result' });
  if (screenshots)
    await page.getByRole('region', { name: 'Workflow canvas' }).screenshot({
      path: join(screenshots, 'renamed-and-duplicated.png'),
    });

  await button(page, 'Publish').click();
  await expect(page.getByText('Published version 1.', { exact: true })).toBeVisible();
  await button(page, 'Run v1').click();
  await button(page, 'Start run').click();
  await expect(page).toHaveURL(/\/runs\/[\w-]+$/);
  const runPath = new URL(page.url()).pathname.replace(/^\/w\//, '/api/v1/workspaces/');
  const getRun = async () => (await page.request.get(runPath)).json();
  await expect.poll(async () => (await getRun()).status, { timeout: 25_000 }).toBe('succeeded');
  const run = await getRun();
  expect(run.workflowVersion).toBe(1);
  expect(run.output.nodes['first-review'].result).toBeDefined();
  expect(run.output.nodes.report.forwarded).toEqual(run.output.nodes['first-review'].result);
  expect(run.output.nodes.report_copy).toEqual(run.output.nodes.report);
});
