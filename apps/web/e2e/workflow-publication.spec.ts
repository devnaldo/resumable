import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const password = 'Disposable-Publication-Fixture-123!';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const description = (page: Page) => page.getByLabel('Description', { exact: true });

async function setup(page: Page) {
  const email = `publication-${crypto.randomUUID()}@example.invalid`;
  await page.goto('/register');
  await page.getByLabel('Display name').fill('Publication verifier');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await button(page, 'Create account').click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await page.getByLabel('Name').fill('Publication verification');
  await button(page, 'Create workspace').click();
  await page.getByRole('link', { name: 'Workflows', exact: true }).click();
  await page.getByLabel('Name').fill('Publication concurrency');
  await button(page, 'Create workflow').click();
  await expect(page).toHaveURL(/\/workflows\/[\w-]+(?:\/edit)?$/);
  if (!page.url().endsWith('/edit')) {
    await page.getByRole('link', { name: /open visual editor/i }).click();
  }
  await expect(page).toHaveURL(/\/workflows\/[\w-]+\/edit$/);
  const editorUrl = page.url();
  const apiPath = new URL(editorUrl).pathname
    .replace(/^\/w\//, '/api/v1/workspaces/')
    .replace(/\/edit$/, '');
  const csrf = (await page.context().cookies()).find(({ name }) =>
    ['resumable_csrf', '__Host-resumable_csrf'].includes(name),
  );
  expect(csrf).toBeDefined();
  const headers = { 'x-csrf-token': decodeURIComponent(csrf!.value) };
  await button(page, 'Add Transform').click();
  await description(page).fill('Original visual definition');
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  return { apiPath, editorUrl, email, headers };
}

async function version(page: Page, apiPath: string, number: number) {
  const response = await page.request.get(`${apiPath}/versions/${number}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function expectVersionNumbers(page: Page, apiPath: string, numbers: number[]) {
  const response = await page.request.get(`${apiPath}/versions`);
  expect(response.status()).toBe(200);
  expect((await response.json()).map(({ version }: { version: number }) => version)).toEqual(
    numbers,
  );
}

test('external publication wins against an in-flight editor request and preserves the visual draft', async ({
  page,
}) => {
  const { apiPath, headers } = await setup(page);
  const keyResponse = await page.request.post(apiPath.replace(/\/workflows\/[^/]+$/, '/api-keys'), {
    headers,
    data: { name: 'Programmatic publisher', scopes: ['workflows:write'] },
  });
  expect(keyResponse.status()).toBe(201);
  const { secret } = await keyResponse.json();
  const external = {
    schemaVersion: '1',
    nodes: [{ id: 'external', type: 'transform', config: {}, outputs: ['result'] }],
  };
  const publishExternal = async (expectedVersion: number) => {
    const published = await page.request.post(`${apiPath}/versions`, {
      headers: { authorization: `Bearer ${secret}` },
      data: { definition: external },
    });
    expect(published.status()).toBe(201);
    expect(await published.json()).toMatchObject({ version: { version: expectedVersion } });
  };
  const publishRoute = '**/draft/publish';
  await page.route(
    publishRoute,
    async (route) => {
      await publishExternal(1);
      await route.continue();
    },
    { times: 1 },
  );

  await button(page, 'Publish').click();
  await expect(page.getByRole('alert')).toContainText('The published head changed.');
  await expect(button(page, 'Publish')).toBeDisabled();
  await expect(description(page)).toHaveValue('Original visual definition');
  await expectVersionNumbers(page, apiPath, [1]);
  const initial = await version(page, apiPath, 1);
  expect(initial.definition).toMatchObject(external);

  await button(page, 'Keep my edits').click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  await button(page, 'Publish').click();
  await expect(page.getByText('Published version 2.')).toBeVisible();
  expect(await version(page, apiPath, 1)).toEqual(initial);
  expect((await version(page, apiPath, 2)).definition.nodes[0]).toMatchObject({
    id: 'transform',
    config: { description: 'Original visual definition' },
  });
  await expectVersionNumbers(page, apiPath, [2, 1]);

  await description(page).fill('Visual editor acquires the lock first');
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  await page.route(
    publishRoute,
    async (route) => {
      const visual = await route.fetch();
      expect(visual.status()).toBe(201);
      await publishExternal(4);
      await route.fulfill({ response: visual });
    },
    { times: 1 },
  );
  await button(page, 'Publish').click();
  await expect(page.getByText('Published version 3.')).toBeVisible();
  await expectVersionNumbers(page, apiPath, [4, 3, 2, 1]);
  expect((await version(page, apiPath, 3)).definition.nodes[0].config.description).toBe(
    'Visual editor acquires the lock first',
  );
  expect((await version(page, apiPath, 4)).definition).toMatchObject(external);
});

test('separate editor sessions preserve losing edits and retry the same committed publication', async ({
  page,
  browser,
}, testInfo) => {
  const { apiPath, editorUrl, email } = await setup(page);
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    const login = await other.request.post(new URL('/api/v1/auth/login', editorUrl).toString(), {
      data: { email, password },
    });
    expect(login.status()).toBe(200);
    await other.goto(editorUrl);
    await other
      .getByRole('region', { name: 'Workflow canvas' })
      .locator('.react-flow__node[data-id="transform"]')
      .click();
    await expect(description(other)).toHaveValue('Original visual definition');

    await description(page).fill('Winning session');
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
    await page.route(
      '**/draft/publish',
      async (route) => {
        const result = await route.fetch();
        expect(result.status()).toBe(201);
        expect(await result.json()).toMatchObject({ version: { version: 1 } });
        await route.abort('failed');
      },
      { times: 1 },
    );
    await button(page, 'Publish').click();
    await expect(button(page, 'Retry publication')).toBeEnabled();
    await expect(page.getByText('Publication confirmation pending')).toBeVisible();
    const committed = await version(page, apiPath, 1);
    expect(committed.definition.nodes[0].config.description).toBe('Winning session');
    await button(page, 'Retry publication').click();
    await expect(page.getByText('Published version 1.')).toBeVisible();
    await expectVersionNumbers(page, apiPath, [1]);

    await description(other).fill('Unsaved second-session edit');
    await button(other, 'Publish').click();
    await expect(other.getByRole('alert')).toContainText('The draft revision changed.');
    await expect(description(other)).toHaveValue('Unsaved second-session edit');
    await expect(button(other, 'Publish')).toBeDisabled();
    await expectVersionNumbers(page, apiPath, [1]);
    const screenshots = process.env['RESUMABLE_02C_SCREENSHOT_DIR'];
    if (screenshots) {
      const path = join(screenshots, 'publication-conflict.png');
      await other.screenshot({ path });
      await testInfo.attach('Independent editor retains its edit after a conflict', {
        path,
        contentType: 'image/png',
      });
    }
    other.once('dialog', (dialog) => void dialog.accept());
    await button(other, 'Keep my edits').click();
    await expect(other.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
    await button(other, 'Publish').click();
    await expect(other.getByText('Published version 2.')).toBeVisible();
    expect(await version(page, apiPath, 1)).toEqual(committed);
    expect((await version(page, apiPath, 2)).definition.nodes[0].config.description).toBe(
      'Unsaved second-session edit',
    );
    await expectVersionNumbers(page, apiPath, [2, 1]);
  } finally {
    await otherContext.close();
  }
});
