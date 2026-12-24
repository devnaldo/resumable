import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.skip(
  process.env['RESUMABLE_OP03_FIXTURE'] !== '1',
  'Requires the isolated managed Gemini fixture',
);
test.use({
  headless: process.env['RESUMABLE_OP03_HEADLESS'] === '1',
  launchOptions: { slowMo: process.env['RESUMABLE_OP03_HEADLESS'] === '1' ? 0 : 300 },
  video: 'on',
  trace: 'off',
});

const original = 'fixture-operation-03-original';
const rotated = 'fixture-operation-03-rotated';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });

test('manages a Gemini connection, runs a calculator agent, and replays after deletion', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.goto('/register');
  await page.getByLabel('Display name').fill('Connection acceptance');
  await page.getByLabel('Email').fill(`connection-${randomUUID()}@example.test`);
  await page.getByLabel('Password').fill('Disposable-Test-Fixture-123!');
  await button(page, 'Create account').click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await page.getByLabel('Name', { exact: true }).fill('Managed Gemini acceptance');
  await button(page, 'Create workspace').click();
  await expect(page.getByRole('heading', { name: 'Execution overview' })).toBeVisible();
  const workspace = new URL(page.url()).pathname.split('/')[2];
  const base = `/api/v1/workspaces/${workspace}`;

  await link(page, 'Connections').click();
  await page.getByLabel('Connection name').fill('Gemini calculator fixture');
  await page.getByLabel('API key', { exact: true }).fill(original);
  await button(page, 'Add connection').click();
  await expect(page.getByLabel('API key', { exact: true })).toBeEmpty();
  await button(page, 'Test connection').click();
  await expect(page.getByText('Metadata access succeeded. Inference was not tested.')).toBeVisible({
    timeout: 30_000,
  });
  await button(page, 'Show models').click();
  await expect(page.getByText('op03-calculator', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('discovered-model.png') });

  await link(page, 'Workflows').click();
  await page.getByLabel('Name', { exact: true }).fill('Managed calculator');
  await button(page, 'Create workflow').click();
  await page.getByRole('link', { name: /Open visual editor/i }).click();
  const editor = page.url();
  await button(page, 'Add AI agent').press('Enter');
  await page.getByLabel('Agent name', { exact: true }).fill('managed_calculator');
  await page
    .getByLabel('Instructions', { exact: true })
    .fill('Calculate 2+3 and report the result.');
  const popup = page.waitForEvent('popup');
  await link(page, 'Manage connections (opens in a new tab)').click();
  const setup = await popup;
  await expect(setup.getByRole('heading', { name: 'Connections', exact: true })).toBeVisible();
  await setup.close();
  await expect(page.getByLabel('Instructions', { exact: true })).toHaveValue(
    'Calculate 2+3 and report the result.',
  );
  await page
    .getByLabel('Provider', { exact: true })
    .selectOption({ label: 'Gemini calculator fixture · gemini' });
  await page.getByLabel('Discovered model').selectOption('op03-calculator');
  await page.getByLabel('calculator', { exact: true }).check();
  await page.getByLabel('Response format', { exact: true }).selectOption('json_object');
  await button(page, 'Save draft').click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  await button(page, 'Publish').click();
  await expect(page.getByText('Published version 1.', { exact: true })).toBeVisible();

  async function execute(generation: number) {
    await button(page, 'Run v1').click();
    await button(page, 'Start run').click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
    const run = page.url();
    const id = new URL(run).pathname.split('/').at(-1);
    const history = async () => (await page.request.get(`${base}/runs/${id}/history`)).json();
    await expect
      .poll(async () => (await history()).run.status, { timeout: 30_000 })
      .toBe('succeeded');
    const recorded = await history();
    expect(recorded.modelCalls).toEqual([
      expect.objectContaining({ credentialGeneration: generation }),
      expect.objectContaining({ credentialGeneration: generation }),
    ]);
    expect(recorded.toolCalls).toEqual([expect.objectContaining({ result: { value: 5 } })]);
    expect(JSON.stringify(recorded)).not.toContain(original);
    expect(JSON.stringify(recorded)).not.toContain(rotated);
    return run;
  }

  const firstRun = await execute(1);
  await page.screenshot({ path: testInfo.outputPath('managed-agent-run.png') });
  await link(page, 'Connections').click();
  await page.getByLabel('Replacement API key').fill(rotated);
  const rotation = page.waitForResponse((response) => response.url().endsWith('/rotate'));
  await button(page, 'Rotate credential').click();
  expect((await rotation).ok()).toBe(true);
  await expect(page.getByLabel('Replacement API key')).toBeEmpty();
  await page.goto(editor);
  await execute(2);

  await link(page, 'Connections').click();
  await button(page, 'Disable').click();
  await expect(page.getByText('Gemini · disabled', { exact: true })).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, 'Revoke credential').click();
  await expect(page.getByText('Gemini · revoked', { exact: true })).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  const deletion = page.waitForResponse((response) => response.request().method() === 'DELETE');
  await button(page, 'Delete connection').click();
  expect((await deletion).ok()).toBe(true);
  await page.goto(firstRun);
  await button(page, 'Create replay').click();
  await expect(page.getByText(/Replay [0-9a-f]{8}/)).toBeVisible();
});
