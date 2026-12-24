import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const API = '/api/v1';

async function ownerOrMember(page: Page) {
  const email = `permissions-${randomUUID()}@example.com`;
  const response = await page.request.post(`${API}/auth/register`, {
    data: { email, password: 'Synthetic-Workspace-123!', displayName: 'Test account' },
  });
  expect(response.status()).toBe(201);
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  return { email, headers: { 'x-csrf-token': csrfToken } };
}

test('owner sees persisted revocation and a functional narrow workspace menu', async ({
  page,
}, testInfo) => {
  const { headers } = await ownerOrMember(page);
  const createWorkspace = async (name: string) => {
    const response = await page.request.post(`${API}/workspaces`, { headers, data: { name } });
    expect(response.status()).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const workspace = await createWorkspace('Permissions acceptance');
  const other = await createWorkspace('Secondary acceptance');
  const root = `/w/${workspace}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${root}/overview`);
  const navigate = async (label: string, slug: string) => {
    await page.getByText('Workspace navigation', { exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Workspace' })
      .getByRole('link', { name: label, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${root}/${slug}$`));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  };
  for (const [label, slug] of [
    ['Workflows', 'workflows'],
    ['Runs', 'runs'],
    ['Approvals', 'approvals'],
    ['Settings', 'settings'],
    ['Overview', 'overview'],
    ['API keys', 'api-keys'],
  ]) {
    await navigate(label!, slug!);
  }
  await page.getByLabel('Name', { exact: true }).fill('Revocation acceptance');
  await page.getByRole('checkbox', { name: 'workflows:read' }).check();
  await page.getByRole('button', { name: 'Create key' }).click();
  const secret = await page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Copy this secret now' }) })
    .locator('.mono')
    .textContent();
  expect(secret).toBeTruthy();
  const workflows = `${API}/workspaces/${workspace}/workflows`;
  const keyClient = await page.context().browser()!.newContext();
  const keyHeaders = { Authorization: `Bearer ${secret}` };
  try {
    expect((await keyClient.request.get(workflows, { headers: keyHeaders })).status()).toBe(200);
    const row = page.getByRole('row').filter({ hasText: 'Revocation acceptance' });
    await expect(row.getByText('Active', { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Revoke' }).click();
    await expect(row.getByText('Revoked', { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Revoke' })).toHaveCount(0);
    expect((await keyClient.request.get(workflows, { headers: keyHeaders })).status()).toBe(401);
    await page.reload();
    await expect(row.getByText('Revoked', { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Revoke' })).toHaveCount(0);
    await page.setViewportSize({ width: 768, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      768,
    );
  } finally {
    await keyClient.close();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('combobox', { name: 'Workspace', exact: true }).selectOption(other);
  await expect(page).toHaveURL(new RegExp(`/w/${other}/overview$`));
  await page.getByRole('combobox', { name: 'Workspace', exact: true }).selectOption(workspace);
  await navigate('API keys', 'api-keys');
  await expect(
    page.getByRole('row').filter({ hasText: 'Revocation acceptance' }).getByText('Revoked'),
  ).toBeVisible();
  await page.getByText('Workspace navigation', { exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('mobile-navigation-revoked-key.png') });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(`${root}/overview`);
  await expect(page).toHaveURL(/\/login$/);
});

test('member has read-only settings and cannot manage keys through UI or API', async ({
  page,
  browser,
}) => {
  const { headers } = await ownerOrMember(page);
  const memberContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const member = await memberContext.newPage();
    const identity = await ownerOrMember(member);
    const response = await page.request.post(`${API}/workspaces`, {
      headers,
      data: { name: 'Member permissions' },
    });
    expect(response.status()).toBe(201);
    const { id } = (await response.json()) as { id: string };
    const endpoint = `${API}/workspaces/${id}`;
    const added = await page.request.post(`${endpoint}/members`, {
      headers,
      data: { email: identity.email, role: 'member' },
    });
    expect(added.status()).toBe(201);
    const key = await page.request.post(`${endpoint}/api-keys`, {
      headers,
      data: { name: 'Owner key', scopes: ['runs:read'] },
    });
    expect(key.status()).toBe(201);
    const { apiKey } = (await key.json()) as { apiKey: { id: string } };
    const route = `/w/${id}`;
    await member.goto(`${route}/api-keys`);
    await expect(member.getByText('Only workspace owners can manage API keys.')).toBeVisible();
    await expect(member.getByRole('button', { name: 'Create key' })).toHaveCount(0);
    await member.getByText('Workspace navigation', { exact: true }).click();
    await expect(member.getByRole('link', { name: 'API keys' })).toHaveCount(0);
    await member.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(member.getByRole('heading', { name: 'Member access' })).toBeVisible();
    await expect(member.getByRole('button', { name: /add member|remove/i })).toHaveCount(0);
    expect((await member.request.get(`${endpoint}/api-keys`)).status()).toBe(403);
    expect(
      (
        await member.request.post(`${endpoint}/api-keys`, {
          headers: identity.headers,
          data: { name: 'Denied', scopes: ['runs:read'] },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await member.request.delete(`${endpoint}/api-keys/${apiKey.id}`, {
          headers: identity.headers,
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await member.request.post(`${endpoint}/members`, {
          headers: identity.headers,
          data: { email: identity.email, role: 'owner' },
        })
      ).status(),
    ).toBe(403);
    await page.goto(`${route}/settings`);
    await expect(page.getByRole('button', { name: 'Add member' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  } finally {
    await memberContext.close();
  }
});
