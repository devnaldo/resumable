#!/usr/bin/env node
/**
 * Stage 14 packaged-stack verification.
 *
 * Builds API/worker/web images, starts an isolated Compose project, applies
 * migrations explicitly, runs a credential-free quickstart through the reverse
 * proxy, verifies restart persistence, and removes only its own project/volume.
 *
 * Requires: Docker, built SDK/examples dist, Node 20+, and no paid credentials.
 * Run: corepack pnpm build && node tests/selfhosted/verify.mjs
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMPOSE_FILE = join(ROOT, 'compose.selfhosted.yaml');
const SDK_PATH = join(ROOT, 'packages/sdk/dist/index.js');
const EXAMPLES_PATH = join(ROOT, 'examples/sdk/dist/definitions.js');
const CLI_PATH = join(ROOT, 'packages/cli/dist/bin.js');
const project = `resumable_selfhosted_${process.pid}_${randomUUID().slice(0, 8)}`;
const apiImage = `${project}-api`;
const workerImage = `${project}-worker`;
const webImage = `${project}-web`;
const overallStarted = performance.now();
const timings = {};
const checks = [];
const safeEnv = { ...process.env };
const composeSource = await readFile(COMPOSE_FILE, 'utf8');
// Compose prioritizes the process environment over --env-file. Keep the
// isolated test's URL, credentials, images, and port independent of the host.
for (const [, key] of composeSource.matchAll(/\$\{([A-Z][A-Z0-9_]*)(?=[:}])/g)) {
  delete safeEnv[key];
}
for (const key of ['RESUMABLE_CONFIG', 'RESUMABLE_API_KEY_FILE']) delete safeEnv[key];

function phase(name, action) {
  const started = performance.now();
  const result = action();
  timings[name] = Math.round(performance.now() - started);
  return result;
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: ROOT,
    stdio: options.stdio ?? 'pipe',
    encoding: 'utf8',
    env: { ...safeEnv, ...options.env },
    maxBuffer: 20 * 1024 * 1024,
  });
}

function compose(args, options = {}) {
  return run(
    'docker',
    ['compose', '-p', project, '--env-file', envFile, '-f', COMPOSE_FILE, ...args],
    options,
  );
}

function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`Check failed: ${name}${detail ? ` (${detail})` : ''}`);
  console.log(`ok  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function cookiePair(setCookies, name) {
  for (const cookie of setCookies) {
    const pair = cookie.split(';', 1)[0];
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return undefined;
}

async function jsonRequest(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    body = text;
  }
  return { response, body, text };
}

async function waitFor(label, predicate, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await predicate();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${label}: ${last instanceof Error ? last.message : last}`);
}

async function waitForStack(baseUrl) {
  await waitFor('reverse proxy', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health/ready`).catch(() => undefined);
    return response?.status === 200;
  });
  const web = await fetch(`${baseUrl}/`).catch(() => undefined);
  if (!web || web.status !== 200) throw new Error('Web application did not respond.');
  const html = await web.text();
  if (!html.includes('Resumable'))
    throw new Error('Web application did not return Resumable HTML.');
}

async function waitForTerminal(client, runId, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await client.getRun(runId);
    if (['succeeded', 'failed', 'cancelled', 'needs_attention'].includes(run.status)) return run;
    if (Date.now() >= deadline) throw new Error(`Run ${runId} did not finish: ${run.status}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

async function pendingApproval(client, runId) {
  return waitFor('pending approval', async () => {
    const approvals = await client.listApprovals({ status: 'pending', limit: 100 });
    return approvals.find((item) => item.runId === runId);
  });
}

const scratchDir = await mkdtemp(join(tmpdir(), 'resumable-selfhosted-'));
const envFile = join(scratchDir, 'env');
const port = await freePort();
const baseUrl = `http://127.0.0.1:${port}`;
let failed = false;

try {
  await writeFile(
    envFile,
    [
      `RESUMABLE_PORT=${port}`,
      'POSTGRES_USER=resumable',
      'POSTGRES_PASSWORD=stage14_test_only',
      'POSTGRES_DB=resumable',
      'COOKIE_SECURE=false',
      'TRUST_PROXY=true',
      'GITHUB_DEMO_FIXTURE=true',
      'WORKER_LEASE_MS=4000',
      'WORKER_RECOVERY_INTERVAL_MS=200',
      'AUTH_LOGIN_IP_RATE_LIMIT_MAX=2',
      'LOG_LEVEL=info',
      ...(process.env['VERIFY_METRICS'] === '1' ? ['OPERATIONAL_METRICS_INTERVAL_MS=1000'] : []),
      `RESUMABLE_API_IMAGE=${apiImage}`,
      `RESUMABLE_WORKER_IMAGE=${workerImage}`,
      `RESUMABLE_WEB_IMAGE=${webImage}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  await chmod(envFile, 0o600);

  phase('buildApiMs', () =>
    run('docker', [
      'build',
      '-f',
      'docker/node.Dockerfile',
      '--build-arg',
      'APP=api',
      '-t',
      apiImage,
      '.',
    ]),
  );
  phase('buildWorkerMs', () =>
    run('docker', [
      'build',
      '-f',
      'docker/node.Dockerfile',
      '--build-arg',
      'APP=worker',
      '-t',
      workerImage,
      '.',
    ]),
  );
  phase('buildWebMs', () =>
    run('docker', ['build', '-f', 'docker/web.Dockerfile', '-t', webImage, '.']),
  );

  const migration = phase('migrateMs', () => compose(['run', '--rm', 'migrate']));
  check('migration 0016 applied', migration.includes('0016_allow_operator_task_rearm'));

  phase('startMs', () => compose(['up', '-d', '--no-build']));
  await waitForStack(baseUrl);
  check('reverse proxy serves web and API', true, baseUrl);

  const [ownerLicense, browserNotices] = await Promise.all(
    ['/license.txt', '/third-party-notices.md'].map((path) => jsonRequest(`${baseUrl}${path}`)),
  );
  check(
    'packaged web serves Resumable and bundled dependency licenses',
    ownerLicense.response.ok &&
      ownerLicense.text.includes('Copyright (c) 2026 Kartik Mohan') &&
      browserNotices.response.ok &&
      browserNotices.text.includes('@xyflow/react'),
  );

  const register = await jsonRequest(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: `quickstart-${Date.now()}@example.com`,
      password: 'Resumable-Quickstart-Password-123!',
      displayName: 'Quickstart Developer',
    }),
  });
  check('registration through proxy', register.response.status === 201);
  const setCookies = register.response.headers.getSetCookie();
  const sessionCookie = cookiePair(setCookies, 'resumable_session');
  const csrfCookie = cookiePair(setCookies, 'resumable_csrf');
  check('session and CSRF cookies issued', Boolean(sessionCookie && csrfCookie));
  const csrfToken = register.body.csrfToken;
  const cookieHeader = `${sessionCookie}; ${csrfCookie}`;

  const loginStatuses = [];
  for (let index = 1; index <= 3; index += 1) {
    const attempt = await jsonRequest(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': `203.0.113.${index}`,
      },
      body: JSON.stringify({
        email: `rate-limit-${Date.now()}@example.com`,
        password: 'wrong-password',
      }),
    });
    loginStatuses.push(attempt.response.status);
  }
  check(
    'forged X-Forwarded-For cannot bypass proxy rate limits',
    loginStatuses[0] === 401 && loginStatuses[1] === 401 && loginStatuses[2] === 429,
    loginStatuses.join(','),
  );

  const workspace = await jsonRequest(`${baseUrl}/api/v1/workspaces`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: cookieHeader,
      'x-csrf-token': csrfToken,
    },
    body: JSON.stringify({ name: 'Quickstart Workspace' }),
  });
  check('workspace creation', workspace.response.status === 201);
  const workspaceId = workspace.body.id;

  const key = await jsonRequest(`${baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: cookieHeader,
      'x-csrf-token': csrfToken,
    },
    body: JSON.stringify({
      name: 'quickstart',
      scopes: [
        'workflows:read',
        'workflows:write',
        'runs:read',
        'runs:write',
        'runs:resolve',
        'approvals:read',
        'approvals:write',
      ],
    }),
  });
  check('one-time API key creation', key.response.status === 201 && Boolean(key.body.secret));

  const { createClient } = await import(SDK_PATH);
  const { basicWorkflow, llmWorkflow, agentWorkflow, githubPrRiskWorkflow, budgetWorkflow } =
    await import(EXAMPLES_PATH);
  const client = createClient({
    baseUrl: `${baseUrl}/api/v1`,
    apiKey: key.body.secret,
    workspaceId,
  });

  async function publishAndStart(definition, name, input = {}, budget) {
    const validation = await client.validateWorkflow(definition);
    if (!validation.valid) throw new Error(`Invalid ${name}: ${JSON.stringify(validation.issues)}`);
    const workflow = await client.createWorkflow({ name: `${name} ${Date.now()}` });
    const published = await client.publishWorkflowVersion(workflow.id, definition);
    const started = await client.startRun(workflow.id, {
      version: published.version.version,
      input,
      ...(budget !== undefined ? { budget } : {}),
      idempotencyKey: `${name}-${Date.now()}`,
    });
    return started.run;
  }

  const basicRun = await publishAndStart(basicWorkflow, 'quickstart-basic');
  let snapshots = 0;
  let events = 0;
  const streamResult = await client.streamRun(basicRun.id, {
    onSnapshot: () => {
      snapshots += 1;
    },
    onEvent: () => {
      events += 1;
    },
  });
  check('live SSE execution through proxy', streamResult.reason === 'terminal');
  check('snapshot and durable events observed', snapshots > 0 && events > 0);
  check('basic workflow succeeded', streamResult.run?.status === 'succeeded');
  const history = await client.getHistory(basicRun.id, { limit: 100 });
  check(
    'flight recorder available',
    history.events.length > 0 && history.budget.runId === basicRun.id,
  );

  const llmRun = await publishAndStart(llmWorkflow, 'quickstart-llm', { topic: 'durability' });
  const llmFinished = await waitForTerminal(client, llmRun.id);
  check('mock LLM workflow succeeded', llmFinished.status === 'succeeded');
  const llmHistory = await client.getHistory(llmRun.id, { limit: 100 });
  check('model-call evidence recorded', llmHistory.modelCalls.length > 0);

  const agentRun = await publishAndStart(agentWorkflow, 'quickstart-agent', {
    question: 'What is 6 * 7?',
  });
  const agentFinished = await waitForTerminal(client, agentRun.id);
  check('checkpointed agent workflow succeeded', agentFinished.status === 'succeeded');

  const retryDefinition = {
    schemaVersion: '1',
    nodes: [
      {
        id: 'flaky',
        type: 'tool',
        outputs: ['value'],
        retry: { maxAttempts: 2, backoffSeconds: 0 },
        config: { tool: '__simulate__', parameters: { mode: 'retryable_failure' } },
      },
    ],
  };
  const retryRun = await publishAndStart(retryDefinition, 'quickstart-retry');
  const retryFinished = await waitForTerminal(client, retryRun.id);
  const retryTasks = await client.listTasks(retryRun.id);
  check(
    'retry/recovery demonstration',
    retryFinished.status === 'failed' && retryTasks[0]?.attemptCount === 2,
  );

  const recoveryRun = await publishAndStart(
    {
      schemaVersion: '1',
      nodes: [
        { id: 'upstream', type: 'transform', outputs: ['value'], config: {} },
        {
          id: 'slow',
          type: 'tool',
          dependencies: ['upstream'],
          outputs: ['value'],
          retry: { maxAttempts: 2, backoffSeconds: 0 },
          config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 5000 } },
        },
      ],
    },
    'quickstart-worker-recovery',
  );
  await waitFor('durable reservation during slow task', async () =>
    (await client.listBudgetReservations(recoveryRun.id)).some(
      (reservation) => reservation.source === 'node_tool' && reservation.status === 'reserved',
    ),
  );
  const failureStarted = performance.now();
  compose(['kill', '--signal', 'SIGKILL', 'worker']);
  compose(['up', '-d', '--no-build', 'worker']);
  const recovered = await waitForTerminal(client, recoveryRun.id);
  timings.workerRecoveryMs = Math.round(performance.now() - failureStarted);
  const tasksAfterRecovery = await client.listTasks(recovered.id);
  const slow = tasksAfterRecovery.find((task) => task.nodeId === 'slow');
  const upstream = tasksAfterRecovery.find((task) => task.nodeId === 'upstream');
  const slowDetail = slow && (await client.getTask(recovered.id, slow.id));
  check(
    'packaged worker SIGKILL resumes the admitted workflow',
    recovered.status === 'succeeded' &&
      upstream?.attemptCount === 1 &&
      slowDetail?.attempts.map((attempt) => attempt.state).join(',') === 'succeeded,expired',
    `${timings.workerRecoveryMs} ms from kill through terminal observation`,
  );

  const completedWorkerRestart = performance.now();
  const completionToSignalMs = Date.now() - Date.parse(recovered.finishedAt);
  compose(['kill', '--signal', 'SIGKILL', 'worker']);
  compose(['up', '-d', '--no-build', 'worker']);
  const followup = await publishAndStart(basicWorkflow, 'quickstart-post-completion');
  const followupFinished = await waitForTerminal(client, followup.id);
  timings.completedWorkerRestartMs = Math.round(performance.now() - completedWorkerRestart);
  const reread = await client.getTask(recovered.id, slow.id);
  check(
    'worker termination after observed durable completion preserves attempts',
    followupFinished.status === 'succeeded' &&
      reread.attemptCount === 2 &&
      JSON.stringify(reread.attempts) === JSON.stringify(slowDetail.attempts) &&
      JSON.stringify(reread.outputs) === JSON.stringify(slowDetail.outputs),
    `${completionToSignalMs} ms from durable finish to kill command, ${timings.completedWorkerRestartMs} ms through follow-up completion`,
  );

  const budgetRun = await publishAndStart(
    budgetWorkflow,
    'quickstart-budget',
    {},
    {
      tokenLimit: 1,
      modelCallLimit: 1,
    },
  );
  const budgetFinished = await waitForTerminal(client, budgetRun.id);
  check('budget exhaustion demonstration', budgetFinished.status === 'failed');

  const githubRun = await publishAndStart(githubPrRiskWorkflow, 'quickstart-github', {
    repository: 'resumable/demo',
    pullNumber: 42,
    useFixture: true,
  });
  const approval = await pendingApproval(client, githubRun.id);
  check('fixture GitHub risk reaches human approval', Boolean(approval?.id));
  await client.decideApproval(approval.id, {
    decision: 'approve',
    reason: 'Quickstart review.',
    idempotencyKey: `quickstart-approval-${approval.id}`,
  });
  const githubFinished = await waitForTerminal(client, githubRun.id);
  check('fixture GitHub risk workflow succeeded', githubFinished.status === 'succeeded');

  const replay = await client.createReplay(basicRun.id);
  const replayDetail = await client.getReplay(replay.id);
  check('recorded-output replay created', Boolean(replayDetail.transcript));
  check('SDK request ID captured', Boolean(client.lastRequestId));

  const cliDoctor = run('node', [CLI_PATH, 'doctor', '--json'], {
    env: {
      RESUMABLE_BASE_URL: `${baseUrl}/api/v1`,
      RESUMABLE_API_KEY: key.body.secret,
      RESUMABLE_WORKSPACE_ID: workspaceId,
    },
  });
  check('CLI doctor against packaged proxy', JSON.parse(cliDoctor).ok === true);

  if (process.env['VERIFY_METRICS'] === '1') {
    const metricSample = async (service, predicate) =>
      waitFor(`${service} operational metrics`, () => {
        const records = compose(['logs', '--no-color', '--no-log-prefix', '--tail=150', service]);
        return records
          .split('\n')
          .filter((record) => record.includes('"operational_metrics"'))
          .map((record) => JSON.parse(record))
          .find((record) => record.event === 'operational_metrics' && predicate(record));
      });
    const observed = [
      await metricSample('api', (record) => record.counters?.httpResponses > 0 && record.queue),
      await metricSample('worker', (record) => record.counters?.modelCallsSucceeded > 0),
    ];
    const publicMetrics = await fetch(`${baseUrl}/api/v1/metrics`);
    await publicMetrics.body?.cancel();
    const serialized = JSON.stringify(observed);
    check(
      'telemetry available in process logs with no public metrics route',
      publicMetrics.status === 404 &&
        observed.every((record) => record.schemaVersion === 1 && record.postgresPool?.max > 0) &&
        ![key.body.secret, workspaceId, llmRun.id].some((value) => serialized.includes(value)),
    );
  }

  if (process.env['RUN_PLAYWRIGHT'] === '1') {
    phase('playwrightMs', () =>
      run(
        'corepack',
        ['pnpm', '--filter', '@resumable/web', 'exec', 'playwright', 'test', '--reporter=line'],
        {
          env: {
            RESUMABLE_WEB_URL: baseUrl,
            RESUMABLE_E2E_API_URL: `${baseUrl}/api/v1`,
            RESUMABLE_SCREENSHOT_DIR: join(scratchDir, 'screenshots'),
          },
          stdio: 'inherit',
        },
      ),
    );
    check('Playwright browser flows against packaged proxy', true);
  }

  const apiContainer = compose(['ps', '-q', 'api']).trim();
  const postgresContainer = compose(['ps', '-q', 'postgres']).trim();
  const apiPorts = run('docker', ['port', apiContainer]).trim();
  const postgresPorts = run('docker', ['port', postgresContainer]).trim();
  check('API and PostgreSQL are not host-published', apiPorts === '' && postgresPorts === '');
  const apiEnv = run('docker', ['exec', apiContainer, 'printenv']);
  check(
    'provider/GitHub credentials are worker-local',
    !apiEnv.includes('OPENAI_API_KEY') &&
      !apiEnv.includes('GEMINI_API_KEY') &&
      !apiEnv.includes('GITHUB_TOKEN'),
  );
  const workerEnv = run('docker', ['exec', compose(['ps', '-q', 'worker']).trim(), 'printenv']);
  check(
    'worker receives demo/provider configuration',
    workerEnv.includes('GITHUB_DEMO_FIXTURE=true'),
  );
  const serviceContainers = ['api', 'worker', 'web'].map((service) =>
    compose(['ps', '-q', service]).trim(),
  );
  check(
    'packaged API, worker, and web services run without root',
    serviceContainers.every((id) => Number(run('docker', ['exec', id, 'id', '-u']).trim()) > 0),
  );

  phase('restartMs', () => {
    compose(['down']);
    compose(['up', '-d', '--no-build']);
  });
  await waitForStack(baseUrl);
  const persistedRun = await client.getRun(basicRun.id);
  const persistedReplay = await client.getReplay(replay.id);
  check(
    'persistent data survives restart',
    persistedRun.status === 'succeeded' && Boolean(persistedReplay.transcript),
  );
  const repeatedMigration = compose(['run', '--rm', 'migrate']);
  check('repeated migration is a no-op', !repeatedMigration.includes('Up 0'));

  if (process.env['RUN_RELIABILITY'] === '1') {
    phase('reliabilityMs', () =>
      run('node', [join(ROOT, 'tests/reliability/packaged.mjs'), project], { stdio: 'inherit' }),
    );
    check('isolated packaged reliability experiments', true);
  }

  const gracefulServices = ['api', 'worker'];
  const gracefulIds = gracefulServices.map((service) => compose(['ps', '-q', service]).trim());
  phase('shutdownMs', () => compose(['stop', ...gracefulServices]));
  check(
    'packaged API and worker exit cleanly on Compose stop',
    gracefulIds.every((id, index) => {
      const exit = run('docker', ['inspect', '--format', '{{.State.ExitCode}}', id]).trim();
      // Nest re-emits SIGTERM after its shutdown hooks have run.
      return exit === '0' || (gracefulServices[index] === 'api' && exit === '143');
    }),
  );

  const totalMs = Object.values(timings).reduce((sum, value) => sum + value, 0);
  timings.totalMs = totalMs;
  timings.overallMs = Math.round(performance.now() - overallStarted);
  console.log(JSON.stringify({ ok: true, project, baseUrl, timings, checks }, null, 2));
} catch (error) {
  failed = true;
  console.error(
    `self-hosted verification failed: ${error instanceof Error ? error.message : error}`,
  );
  try {
    console.error(compose(['logs', '--no-color', '--tail=80']));
  } catch {
    // Ignore log collection failures.
  }
  process.exitCode = 1;
} finally {
  if (process.env['KEEP_SELFHOSTED'] !== '1') {
    try {
      compose(['down', '-v', '--remove-orphans']);
    } catch {
      // Best effort cleanup of the isolated project only.
    }
    for (const image of [apiImage, workerImage, webImage]) {
      try {
        run('docker', ['image', 'rm', '-f', image]);
      } catch {
        // Image cleanup is best effort.
      }
    }
    await rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
  }
  if (!failed && process.env['KEEP_SELFHOSTED'] !== '1') {
    console.log(`cleaned isolated project ${project}`);
  }
}
