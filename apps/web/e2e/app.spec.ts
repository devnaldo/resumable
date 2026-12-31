import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const API = process.env['RESUMABLE_E2E_API_URL'] ?? 'http://127.0.0.1:4000/api/v1';
const SCREENSHOT_DIR = process.env['RESUMABLE_SCREENSHOT_DIR'] ?? '../../docs/screenshots';

async function csrfHeaders(page: Page): Promise<Record<string, string>> {
  const cookies = await page.context().cookies();
  const csrf = cookies.find(
    (cookie) => cookie.name === 'resumable_csrf' || cookie.name === '__Host-resumable_csrf',
  );
  return {
    'x-csrf-token': csrf ? decodeURIComponent(csrf.value) : '',
    'content-type': 'application/json',
  };
}

async function registerViaApi(page: Page): Promise<{ email: string; password: string }> {
  const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const password = 'Resumable-E2E-Password-123!';
  const response = await page.request.post(`${API}/auth/register`, {
    data: { email, password, displayName: 'E2E User' },
  });
  expect(response.ok()).toBe(true);
  return { email, password };
}

async function createWorkspaceViaApi(page: Page, name: string): Promise<string> {
  const response = await page.request.post(`${API}/workspaces`, {
    headers: await csrfHeaders(page),
    data: { name },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

async function createWorkflowViaApi(
  page: Page,
  workspaceId: string,
  name: string,
  definition: unknown,
): Promise<string> {
  const workflow = await page.request.post(`${API}/workspaces/${workspaceId}/workflows`, {
    headers: await csrfHeaders(page),
    data: { name },
  });
  expect(workflow.ok()).toBe(true);
  const workflowId = ((await workflow.json()) as { id: string }).id;
  const version = await page.request.post(
    `${API}/workspaces/${workspaceId}/workflows/${workflowId}/versions`,
    { headers: await csrfHeaders(page), data: { definition } },
  );
  expect(version.ok()).toBe(true);
  return workflowId;
}

async function startRunViaApi(
  page: Page,
  workspaceId: string,
  workflowId: string,
  input: unknown = {},
): Promise<string> {
  const response = await page.request.post(
    `${API}/workspaces/${workspaceId}/workflows/${workflowId}/runs`,
    { headers: await csrfHeaders(page), data: { input } },
  );
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { run: { id: string } }).run.id;
}

const APPROVAL_DEFINITION = {
  schemaVersion: '1',
  nodes: [
    {
      id: 'approval',
      type: 'human_approval',
      outputs: ['approvalId', 'decision', 'decidedBy', 'decidedAt', 'reason'],
      config: { instructions: 'Review the change', reason: 'Human approval required' },
    },
  ],
};

test('registers, publishes a workflow, executes a run, and inspects replay', async ({ page }) => {
  await page.goto('/register');
  const email = `e2e-ui-${Date.now()}@example.com`;
  await page.getByLabel('Display name').fill('E2E UI');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Resumable-E2E-Password-123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/workspaces$/);

  await page.getByLabel('Name').fill(`E2E Workspace ${Date.now()}`);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Execution overview' })).toBeVisible();

  await page.getByRole('link', { name: 'Workflows', exact: true }).click();
  await page.getByLabel('Name').fill(`E2E Workflow ${Date.now()}`);
  await page.getByRole('button', { name: 'Create workflow' }).click();
  await expect(page.getByRole('heading', { name: 'Read-only DAG' })).toBeVisible();
  await page.getByRole('button', { name: 'Simple transform' }).click();
  await page.getByRole('button', { name: 'Publish version' }).click();
  await expect(page.getByRole('button', { name: 'v1' })).toBeVisible();
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+/);
  await expect(page.locator('[data-status="succeeded"]').first()).toBeVisible({ timeout: 20_000 });
  await page.screenshot({
    path: join(SCREENSHOT_DIR, '01-execution-overview.png'),
    fullPage: true,
  });

  await page.getByRole('button', { name: 'Create replay' }).click();
  await expect(page.getByText(/Replay [0-9a-f]{8}/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Recorded-output replay')).toBeVisible();
  await page.screenshot({
    path: join(SCREENSHOT_DIR, '05-flight-recorder-replay.png'),
    fullPage: true,
  });
});

test('approves a durable human decision and sees the run continue', async ({ page }) => {
  await registerViaApi(page);
  const workspaceId = await createWorkspaceViaApi(page, `Approval E2E ${Date.now()}`);
  const workflowId = await createWorkflowViaApi(
    page,
    workspaceId,
    'Approval E2E',
    APPROVAL_DEFINITION,
  );
  const runId = await startRunViaApi(page, workspaceId, workflowId);
  await page.goto(`/w/${workspaceId}/runs/${runId}`);
  await expect(page.getByRole('heading', { name: 'Approval required' })).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({ path: join(SCREENSHOT_DIR, '02-approval-pause.png'), fullPage: true });
  await page.getByRole('link', { name: 'Open approval inbox' }).click();
  await page.locator('[data-testid="approval-row"]').first().click();
  await page.screenshot({ path: join(SCREENSHOT_DIR, '06-approval-inbox.png'), fullPage: true });
  await page.getByLabel('Decision reason').fill('Reviewed and approved in the E2E flow.');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('[data-status="approved"]').first()).toBeVisible({ timeout: 20_000 });
  await page.goto(`/w/${workspaceId}/runs/${runId}`);
  await expect(page.locator('[data-status="succeeded"]').first()).toBeVisible({ timeout: 20_000 });
});

test('runs the fixture PR risk analyzer and approves its report', async ({ page }) => {
  await registerViaApi(page);
  const workspaceId = await createWorkspaceViaApi(page, `PR Risk E2E ${Date.now()}`);
  await page.goto(`/w/${workspaceId}/pr-risk`);
  await page.getByRole('button', { name: 'Create and run demo' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+/);
  await expect(page.getByRole('heading', { name: 'Approval required' })).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({ path: join(SCREENSHOT_DIR, '03-pr-risk-approval.png'), fullPage: true });
  await page.getByRole('link', { name: 'Open approval inbox' }).click();
  await page.locator('[data-testid="approval-row"]').first().click();
  await page.getByLabel('Decision reason').fill('Risk report reviewed.');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('[data-status="approved"]').first()).toBeVisible({ timeout: 20_000 });
});

test('creates a one-time API key secret', async ({ page }) => {
  await registerViaApi(page);
  const workspaceId = await createWorkspaceViaApi(page, `Keys E2E ${Date.now()}`);
  await page.goto(`/w/${workspaceId}/api-keys`);
  await page.getByLabel('Name').fill('E2E key');
  await page.getByRole('checkbox', { name: 'runs:read' }).check();
  await page.getByRole('button', { name: 'Create key' }).click();
  const revealedSecret = page.getByText(/^df_[^.]+\..+/);
  await expect(revealedSecret).toBeVisible();
  await expect(page.getByText('Copy this secret now')).toBeVisible();
  await page.screenshot({
    path: join(SCREENSHOT_DIR, '04-api-key-once.png'),
    fullPage: true,
    mask: [revealedSecret],
    maskColor: '#1e293b',
  });
  const [revoked] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        response.url().includes(`/workspaces/${workspaceId}/api-keys/`),
    ),
    page.getByRole('button', { name: 'Revoke' }).click(),
  ]);
  expect(revoked.status()).toBe(204);
});

test('runs the text tool without a model and records pure safety', async ({ page }) => {
  await registerViaApi(page);
  const workspaceId = await createWorkspaceViaApi(page, 'Tool demo');
  await page.goto('/w/' + workspaceId + '/overview');
  await page.getByRole('link', { name: /Explore scenarios/ }).click();
  const card = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Text statistics' }) })
    .last();
  await card.getByRole('button', { name: 'Create run' }).click();
  await card.getByRole('link', { name: 'Open run' }).click();
  await expect(page.locator('[data-status="succeeded"]').first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('pure', { exact: true }).first()).toBeVisible();
});
