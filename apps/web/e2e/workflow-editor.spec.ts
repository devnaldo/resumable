import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const screenshots = process.env['RESUMABLE_EDITOR_SCREENSHOT_DIR'];
test.use({ actionTimeout: 12_000, navigationTimeout: 20_000 });

const article = 'A fictional article about testing durable workflows.';
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
async function capture(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({ path: join(screenshots, `${name}.png`), fullPage: true });
}

async function sessionHeaders(page: Page) {
  const cookies = await page.context().cookies();
  const token = cookies.find(
    ({ name }) => name === 'resumable_csrf' || name === '__Host-resumable_csrf',
  );
  return { 'x-csrf-token': token ? decodeURIComponent(token.value) : '' };
}

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Display name').fill('Visual editor test');
  await page.getByLabel('Email').fill(`visual-${crypto.randomUUID()}@example.invalid`);
  await page.getByLabel('Password').fill('Disposable-Test-Fixture-123!');
  await button(page, 'Create account').click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await page.getByLabel('Name').fill('Visual editor verification');
  await button(page, 'Create workspace').click();
  await expect(page.getByRole('heading', { name: 'Execution overview' })).toBeVisible();
}

async function createWorkflow(page: Page, name: string) {
  await page.goto(page.url().match(/.*\/w\/[\w-]+/)![0] + '/workflows');
  await page.getByLabel('Name').fill(name);
  await button(page, 'Create workflow').click();
  await expect(page).toHaveURL(/\/workflows\/[\w-]+(?:\/edit)?$/);
  const editLink = page.getByRole('link', { name: /open visual editor/i }).first();
  if (!page.url().endsWith('/edit')) {
    await expect(editLink).toBeVisible();
    await editLink.click();
  }
  await expect(page).toHaveURL(/\/workflows\/[\w-]+\/edit$/);
}

async function commitName(page: Page, label: string, name: string) {
  const field = page.getByLabel(label, { exact: true }).last();
  await field.fill(name);
  await field.press('Tab');
}

async function output(page: Page, name: string) {
  if ((await page.getByLabel('Output name', { exact: true }).count()) === 0)
    await button(page, 'Add output').click();
  await commitName(page, 'Output name', name);
}

async function map(page: Page, alias: string, source: string) {
  await button(page, 'Add mapping').click();
  await commitName(page, 'Input alias', alias);
  await page.getByLabel(`Source for ${alias}`, { exact: true }).selectOption(source);
}

async function connect(page: Page, source: string, target: string) {
  await page.getByLabel('Depends on').selectOption(source);
  await page.getByLabel('Dependent node').selectOption(target);
  await button(page, 'Connect dependency').click();
}

async function add(page: Page, name: string) {
  const entry = button(page, new RegExp(`^${name}$`, 'i'));
  await entry.focus();
  await entry.press('Enter');
}

test('authors, persists, publishes, runs, approves, and round-trips a workflow visually', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await register(page);
  await createWorkflow(page, 'Article editorial workflow');
  const canvas = page.getByRole('region', { name: 'Workflow canvas' });
  await expect(canvas.locator('.react-flow__node')).toHaveCount(1);
  await button(page, 'Fit View').click();
  await expect(canvas.locator('.react-flow__node').first()).toBeInViewport();
  await capture(page, '01-empty-editor');
  await capture(page, '02-node-library');
  await button(page, 'Add workflow input').click();
  await commitName(page, 'Input name', 'article');
  await expect(page.getByLabel('Required')).toBeChecked();

  await add(page, 'Add LLM');
  await page.getByLabel('Provider', { exact: true }).selectOption('simulated');
  await page.getByLabel('Model', { exact: true }).fill('review-model');
  await page.getByLabel('Prompt', { exact: true }).fill('Review the article for clarity.');
  await output(page, 'feedback');
  await map(page, 'article', '$inputs.article');
  await capture(page, '03-llm-configuration');

  await add(page, 'Add LLM');
  await page.getByLabel('Provider', { exact: true }).selectOption('simulated');
  await page.getByLabel('Model', { exact: true }).fill('rewrite-model');
  await page.getByLabel('Prompt', { exact: true }).fill('Rewrite the article using the feedback.');
  await output(page, 'revised');
  const ids = await page.getByLabel('Dependent node').locator('option').allTextContents();
  const [, review, rewrite] = ids;
  await connect(page, review!, rewrite!);
  await map(page, 'article', '$inputs.article');
  await map(page, 'review', `$nodes.${review}.outputs.feedback`);
  await capture(page, '05-data-mapping');
  await connect(page, rewrite!, review!);
  await expect(page.getByText(/cycle/i).first()).toBeVisible();

  await add(page, 'Add Human approval');
  await page
    .getByLabel('Approval instructions', { exact: true })
    .fill('Approve this simulated rewrite.');
  const approval = (await page.getByLabel('Dependent node').locator('option').allTextContents()).at(
    -1,
  )!;
  await connect(page, rewrite!, approval);
  await map(page, 'draft', `$nodes.${rewrite}.outputs.revised`);
  await output(page, 'decision');

  await add(page, 'Add Transform');
  const final = (await page.getByLabel('Dependent node').locator('option').allTextContents()).at(
    -1,
  )!;
  await connect(page, approval, final);
  await page.getByLabel('Description', { exact: true }).fill('Return the approved article.');
  await map(page, 'report', `$nodes.${rewrite}.outputs.revised`);
  await output(page, 'report');
  await button(page, 'Auto-layout').click();
  await expect(canvas.locator('.react-flow__node')).toHaveCount(5);
  await button(page, 'Fit View').click();
  const finalNode = canvas.locator('.react-flow__node').filter({ hasText: final });
  await expect(finalNode).toBeInViewport();
  await capture(page, '06-complete-workflow');
  const save = button(page, /^Save(?: draft)?$/i);
  if (await save.isEnabled()) await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  const editorUrl = page.url();
  await page.reload();
  await expect(page.locator('.react-flow__node').filter({ hasText: final })).toBeVisible();
  await capture(page, '07-persisted-draft');

  const published = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && /\/draft\/publish$/.test(response.url()),
  );
  await button(page, /^Publish(?: version)?$/i).click();
  const publication = await published;
  expect(publication.ok()).toBe(true);
  const version = (await publication.json()).version as { version: number; definitionHash: string };
  expect(version.version).toBe(1);
  await expect(page.getByText('Published version 1.', { exact: true })).toBeVisible();
  await capture(page, '08-published-workflow');

  let streamRequests = 0;
  await page.route('**/runs/*/stream', async (route) => {
    streamRequests++;
    if (streamRequests === 1) {
      await route.fulfill({ contentType: 'text/event-stream', body: 'retry: 100\n\n' });
    } else {
      await route.continue();
    }
  });
  await button(page, /^Run v1$/i).click();
  await page.getByRole('textbox', { name: 'article (string, required)' }).fill(article);
  await button(page, 'Start run').click();
  await expect(page).toHaveURL(/\/runs\/[\w-]+$/);
  await expect(page.getByRole('heading', { name: 'Approval required' })).toBeVisible({
    timeout: 30_000,
  });
  expect(streamRequests).toBeGreaterThanOrEqual(2);
  const runUrl = page.url();
  const apiPath = new URL(runUrl).pathname.replace(/^\/w\//, '/api/v1/workspaces/');
  await expect(page.getByRole('heading', { name: 'Live DAG' })).toBeVisible();
  await capture(page, '09-live-execution-graph');
  await capture(page, '10-human-approval');

  await page.getByLabel('Decision reason').fill('Reviewed the synthetic article.');
  await button(page, 'Approve').click();
  await expect(page.locator('[data-status="succeeded"]').first()).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await (await page.request.get(apiPath)).json()).status, { timeout: 30_000 })
    .toBe('succeeded');
  const run = await (await page.request.get(apiPath)).json();
  expect(run.workflowVersion).toBe(1);
  const history = await (await page.request.get(`${apiPath}/history`)).json();
  const reviewTask = history.tasks.find((task: { nodeId: string }) => task.nodeId === review);
  const rewriteTask = history.tasks.find((task: { nodeId: string }) => task.nodeId === rewrite);
  const rewriteCall = history.modelCalls.find(
    (call: { taskId: string }) => call.taskId === rewriteTask.id,
  );
  const inputLine = rewriteCall.request.messages[0].content.split('\n\nInputs:\n').at(-1);
  expect(JSON.parse(inputLine)).toEqual({ article, review: reviewTask.outputs.feedback });
  expect(run.output.nodes[final].report).toEqual(rewriteTask.outputs.revised);
  await page
    .locator('summary')
    .filter({ hasText: /^Output/ })
    .first()
    .click();
  await capture(page, '11-final-output');

  const workflowPath = new URL(editorUrl).pathname
    .replace(/^\/w\//, '/api/v1/workspaces/')
    .replace(/\/edit$/, '');
  const rejected = await page.request.post(`${workflowPath}/runs`, {
    headers: await sessionHeaders(page),
    data: { version: 1, input: { article } },
  });
  expect(rejected.ok()).toBe(true);
  const rejectedId = (await rejected.json()).run.id;
  await page.goto(runUrl.replace(/[^/]+$/, rejectedId));
  await expect(page.getByRole('heading', { name: 'Approval required' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel('Decision reason').fill('Synthetic rejection for verification.');
  await button(page, 'Reject').click();
  await expect(page.locator('[data-status="failed"]').first()).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      async () =>
        (await (await page.request.get(apiPath.replace(/[^/]+$/, rejectedId))).json()).status,
    )
    .toBe('failed');

  await page.goto(editorUrl);
  const exported = page.waitForEvent('download');
  await button(page, /Export JSON/i).click();
  const path = await (await exported).path();
  await createWorkflow(page, 'Imported article editorial workflow');
  await button(page, 'JSON').click();
  await page.getByLabel('Import JSON').setInputFiles(path!);
  await button(page, 'Apply JSON').click();
  const imported = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && /\/draft\/publish$/.test(response.url()),
  );
  await button(page, /^Publish(?: version)?$/i).click();
  const importResponse = await imported;
  expect(importResponse.ok()).toBe(true);
  expect((await importResponse.json()).version.definitionHash).toBe(version.definitionHash);
  const importedPath = new URL(page.url()).pathname
    .replace(/^\/w\//, '/api/v1/workspaces/')
    .replace(/\/edit$/, '');
  const [original, copy] = await Promise.all([
    page.request.get(`${workflowPath}/versions/1`),
    page.request.get(`${importedPath}/versions/1`),
  ]);
  expect(original.ok() && copy.ok()).toBe(true);
  expect((await copy.json()).definition).toEqual((await original.json()).definition);
});

test('configures agent and tool nodes with keyboard and preserves stale edits on narrow screens', async ({
  page,
}) => {
  await register(page);
  await createWorkflow(page, 'Agent and tool configuration');
  await add(page, 'Add AI Agent');
  await page.getByLabel('Agent name', { exact: true }).fill('editorial_assistant');
  await page.getByRole('checkbox', { name: 'calculator', exact: true }).check();
  await page.getByLabel('Iteration limit').fill('4');
  await capture(page, '04-agent-configuration');

  await add(page, 'Add Tool');
  await page.getByLabel('Tool', { exact: true }).selectOption('github_pr_fetch');
  await page.getByLabel('Use GitHub fixture').check();
  const save = button(page, /^Save(?: draft)?$/i);
  if (await save.isEnabled()) await save.click();
  const draftPath = new URL(page.url()).pathname
    .replace(/^\/w\//, '/api/v1/workspaces/')
    .replace(/\/edit$/, '/draft');
  await expect
    .poll(
      async () =>
        (await (await page.request.get(draftPath)).json()).draft?.definition.nodes[1]?.config
          ?.parameters?.fixture,
    )
    .toBe(true);
  const persisted = await (await page.request.get(draftPath)).json();
  expect(persisted.draft.definition.nodes[0].config.tools).toEqual(['calculator']);
  expect(persisted.draft.definition.nodes[1].config.parameters.fixture).toBe(true);

  const changed = await page.request.put(draftPath, {
    headers: await sessionHeaders(page),
    data: {
      expectedRevision: persisted.draft.revision,
      sourceVersion: persisted.draft.sourceVersion,
      definition: { ...persisted.draft.definition, description: 'Changed by another editor.' },
      layout: persisted.draft.layout,
    },
  });
  expect(changed.ok()).toBe(true);
  await page.getByLabel('Use GitHub fixture').uncheck();
  if (await save.isEnabled()) await save.click();
  await expect(
    page.getByText(/conflict|revision changed|published head changed|changed in another/i).first(),
  ).toBeVisible();
  await expect(page.getByLabel('Use GitHub fixture')).not.toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
