import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.use({
  launchOptions: { slowMo: process.env['RESUMABLE_OP02C_HEADED'] === '1' ? 300 : 0 },
  video: 'on',
});

test.skip(
  process.env['RESUMABLE_OP02C_FIXTURE'] !== '1',
  'Requires the isolated Operation 02C worker',
);

const model = 'operation-02c-business';
const values = { currentRevenue: 150000, previousRevenue: 120000, expenses: 90000 };
const report = { growth: 25, netProfit: 60000, margin: 40 };
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function workspace(page: Page) {
  const registered = await page.request.post('/api/v1/auth/register', {
    data: {
      email: `runtime-${randomUUID()}@example.invalid`,
      displayName: 'Runtime acceptance',
      password: 'Disposable-Test-Fixture-123!',
    },
  });
  expect(registered.status()).toBe(201);
  const { csrfToken } = await registered.json();
  const headers = { 'x-csrf-token': csrfToken };
  const created = await page.request.post('/api/v1/workspaces', {
    headers,
    data: { name: 'Operation 02C acceptance' },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  return { id, headers, api: `/api/v1/workspaces/${id}` };
}

async function runHistory(page: Page, url: string) {
  const response = await page.request.get(`${url}/history`);
  expect(response.ok()).toBe(true);
  return response.json();
}

async function setName(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true }).last();
  await field.fill(value);
  await field.press('Tab');
}

test('authors and executes a multi-step calculator agent in the visual builder', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const tenant = await workspace(page);
  await page.goto(`/w/${tenant.id}/workflows`);
  await page.getByLabel('Name', { exact: true }).fill('Business Analysis Agent');
  await button(page, 'Create workflow').click();
  await page.getByRole('link', { name: /Open visual editor/i }).click();
  for (const name of Object.keys(values)) {
    await button(page, 'Add workflow input').click();
    await setName(page, 'Input name', name);
    await page.getByLabel('Input type', { exact: true }).last().selectOption('number');
  }
  await button(page, 'Add AI agent').press('Enter');
  await page.getByLabel('Agent name', { exact: true }).fill('business_analysis');
  await page.getByLabel('Provider', { exact: true }).selectOption('simulated');
  await page.getByLabel('Model', { exact: true }).fill(model);
  await page
    .getByLabel('Instructions', { exact: true })
    .fill('Use calculator results to report growth, netProfit, and margin.');
  await page.getByLabel('calculator', { exact: true }).check();
  await page.getByLabel('Response format', { exact: true }).selectOption('json_object');
  await page.getByLabel('Iteration limit').fill('4');
  await page.getByLabel('Model call limit').fill('4');
  await page.getByLabel('Tool call limit').fill('3');
  for (const name of Object.keys(values)) {
    await button(page, 'Add mapping').click();
    await setName(page, 'Input alias', name);
    await page.getByLabel(`Source for ${name}`, { exact: true }).selectOption(`$inputs.${name}`);
  }
  for (const name of Object.keys(report)) {
    if (
      name !== 'growth' ||
      (await page.getByLabel('Output name', { exact: true }).count()) === 0
    ) {
      await button(page, 'Add output').click();
    }
    await setName(page, 'Output name', name);
  }
  await button(page, 'Save draft').click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('business-agent-editor.png') });
  await button(page, 'Publish').click();
  await expect(page.getByText('Published version 1.', { exact: true })).toBeVisible();
  await button(page, 'Run v1').click();
  for (const [name, value] of Object.entries(values)) {
    await page.getByRole('spinbutton', { name: new RegExp(name) }).fill(String(value));
  }
  await button(page, 'Start run').click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
  const runId = new URL(page.url()).pathname.split('/').at(-1);
  const url = `${tenant.api}/runs/${runId}`;
  await expect.poll(async () => (await runHistory(page, url)).run.status).toBe('succeeded');
  const history = await runHistory(page, url);
  expect(history.tasks).toEqual([
    expect.objectContaining({ status: 'succeeded', outputs: report }),
  ]);
  expect(history.modelCalls).toHaveLength(4);
  expect(
    history.toolCalls.map(({ result }: { result: { value: number } }) => result.value),
  ).toEqual([25, 60000, 40]);
  expect(history.checkpoints.map(({ kind }: { kind: string }) => kind)).toEqual([
    'model_response',
    'tool_result',
    'model_response',
    'tool_result',
    'model_response',
    'tool_result',
    'model_response',
    'final',
  ]);
  await expect(page.locator('[data-status="succeeded"]').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('business-agent-succeeded.png') });
  const replay = await page.request.post(`${url}/replays`, { headers: tenant.headers });
  expect(replay.ok()).toBe(true);
  expect(await replay.json()).toMatchObject({ status: 'succeeded' });
  const replayed = await runHistory(page, url);
  expect(replayed.modelCalls).toEqual(history.modelCalls);
  expect(replayed.toolCalls).toEqual(history.toolCalls);
});

test('two worker slots overlap simulated model calls and converge exactly once', async ({
  page,
}, testInfo) => {
  const tenant = await workspace(page);
  const workflow = await page.request.post(`${tenant.api}/workflows`, {
    headers: tenant.headers,
    data: { name: 'Parallel model acceptance' },
  });
  expect(workflow.status()).toBe(201);
  const { id } = await workflow.json();
  const base = `${tenant.api}/workflows/${id}`;
  const branch = (id: string) => ({
    id,
    type: 'llm',
    dependencies: ['start'],
    outputs: ['result'],
    config: {
      provider: 'simulated',
      model: `operation-02c-${id}`,
      prompt: 'Simulated delayed response',
    },
  });
  const version = await page.request.post(`${base}/versions`, {
    headers: tenant.headers,
    data: {
      definition: {
        schemaVersion: '1',
        nodes: [
          { id: 'start', type: 'transform', config: {} },
          branch('summary'),
          branch('quality'),
          {
            id: 'final',
            type: 'transform',
            dependencies: ['summary', 'quality'],
            inputs: {
              summary: '$nodes.summary.outputs.result',
              quality: '$nodes.quality.outputs.result',
            },
            outputs: ['summary', 'quality'],
            config: {},
          },
        ],
      },
    },
  });
  expect(version.status(), await version.text()).toBe(201);
  const created = await page.request.post(`${base}/runs`, {
    headers: tenant.headers,
    data: { input: {} },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { run } = await created.json();
  const url = `${tenant.api}/runs/${run.id}`;
  await expect.poll(async () => (await runHistory(page, url)).run.status).toBe('succeeded');
  const history = await runHistory(page, url);
  const { attempts, modelCalls } = history;
  const task = (id: string) =>
    history.tasks.find(({ nodeId }: { nodeId: string }) => nodeId === id);
  const attempt = (id: string) =>
    attempts.find(({ taskId }: { taskId: string }) => taskId === task(id).id);
  const [summary, quality] = ['summary', 'quality'].map((id) =>
    modelCalls.find(({ model }: { model: string }) => model === `operation-02c-${id}`),
  );
  const overlapMs =
    Math.min(Date.parse(summary.finishedAt), Date.parse(quality.finishedAt)) -
    Math.max(Date.parse(summary.createdAt), Date.parse(quality.createdAt));
  expect(overlapMs).toBeGreaterThan(0);
  expect(modelCalls).toHaveLength(2);
  expect(attempts).toHaveLength(4);
  for (const item of attempts) expect(item).toMatchObject({ state: 'succeeded', attemptNumber: 1 });
  for (const id of ['summary', 'quality']) {
    expect(Date.parse(attempt(id).startedAt)).toBeGreaterThanOrEqual(
      Date.parse(attempt('start').finishedAt),
    );
    expect(Date.parse(attempt('final').startedAt)).toBeGreaterThanOrEqual(
      Date.parse(attempt(id).finishedAt),
    );
    expect(
      history.events.filter(
        ({ type, taskId }: { type: string; taskId: string }) =>
          type === 'task_ready' && taskId === task(id).id,
      ),
    ).toHaveLength(1);
  }
  expect(
    history.events.filter(({ type }: { type: string }) => type === 'task_succeeded'),
  ).toHaveLength(4);
  expect(task('final').outputs).toEqual({
    summary: 'Completed operation-02c-summary',
    quality: 'Completed operation-02c-quality',
  });
  const evidence = {
    intervals: [summary, quality].map(({ model, createdAt, finishedAt }) => ({
      model,
      createdAt,
      finishedAt,
    })),
    overlapMs,
    fanIn: attempt('final').startedAt,
  };
  await testInfo.attach('parallel-intervals', {
    body: JSON.stringify(evidence, null, 2),
    contentType: 'application/json',
  });
  console.log(JSON.stringify(evidence));
});
