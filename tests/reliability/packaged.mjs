import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createClient } from '../../packages/sdk/dist/index.js';
import { basicWorkflow, githubPrRiskWorkflow } from '../../examples/sdk/dist/definitions.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const composeFile = join(root, 'compose.selfhosted.yaml');
const project = `resumable_reliability_${process.pid}_${randomUUID().slice(0, 8)}`;
const reusableImages = process.argv[2];
if (
  reusableImages !== undefined &&
  !/^resumable_selfhosted_\d+_[0-9a-f]{8}$/.test(reusableImages)
) {
  throw new Error('Expected a packaged verifier image prefix.');
}
const imagePrefix = reusableImages ?? project;
const scratch = await mkdtemp(join(tmpdir(), `${project}-`));
const envFile = join(scratch, 'env');
const composeEnv = { ...process.env };
for (const [, key] of (await readFile(composeFile, 'utf8')).matchAll(
  /\$\{([A-Z][A-Z0-9_]*)(?=[:}])/g,
)) {
  delete composeEnv[key];
}

const portProbe = createServer();
await new Promise((resolve, reject) => {
  portProbe.once('error', reject);
  portProbe.listen(0, '127.0.0.1', resolve);
});
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const settings = {
  RESUMABLE_PORT: port,
  POSTGRES_USER: 'resumable',
  POSTGRES_PASSWORD: `fixture_${randomUUID()}`,
  POSTGRES_DB: 'resumable',
  RESUMABLE_API_IMAGE: `${imagePrefix}-api`,
  RESUMABLE_WORKER_IMAGE: `${imagePrefix}-worker`,
  RESUMABLE_WEB_IMAGE: `${imagePrefix}-web`,
  WORKER_ID: 'reliability',
  WORKER_CONCURRENCY: 1,
  WORKER_LEASE_MS: 4000,
  WORKER_POLL_INTERVAL_MS: 100,
  WORKER_POLL_MAX_INTERVAL_MS: 500,
  WORKER_RECOVERY_INTERVAL_MS: 250,
  LOG_LEVEL: 'info',
};

function run(command, args, env = composeEnv, timeout = 90_000) {
  return execFileSync(command, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
}

const composeArgs = ['compose', '-p', project, '--env-file', envFile, '-f', composeFile];
const compose = (...args) => run('docker', [...composeArgs, ...args]);
const psqlArgs = [
  'exec',
  '-T',
  'postgres',
  'psql',
  '-U',
  'resumable',
  '-d',
  'resumable',
  '-At',
  '-c',
];

function report(experiment, started, final) {
  console.log(
    JSON.stringify({
      experiment,
      verdict: 'pass',
      elapsedMs: Math.round(performance.now() - started),
      final,
    }),
  );
}

async function writeEnvironment(extra = {}) {
  await writeFile(
    envFile,
    Object.entries({ ...settings, ...extra })
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
    { mode: 0o600 },
  );
}

async function until(label, check, timeout = 45_000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // A request may fail while its service is deliberately unavailable.
    }
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function http(path, options) {
  return fetch(`${origin}/api/v1${path}`, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    ...options,
  });
}

async function ready(status = 200) {
  await until(`readiness HTTP ${status}`, async () => {
    const response = await http('/health/ready');
    await response.body?.cancel();
    return response.status === status;
  });
}

function processIdentity(service) {
  const containerId = compose('ps', '-q', service).trim();
  assert(containerId, `${service} container must be running`);
  return run('docker', [
    'inspect',
    '--format',
    '{{.State.Pid}} {{.State.StartedAt}}',
    containerId,
  ]).trim();
}

async function makeClient() {
  const register = await http('/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'reliability@example.invalid',
      password: `${randomUUID()}A9!`,
      displayName: 'Reliability Fixture',
    }),
  });
  assert.equal(register.status, 201);
  const auth = await register.json();
  const headers = {
    'content-type': 'application/json',
    'x-csrf-token': auth.csrfToken,
    cookie: register.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';', 1)[0])
      .join('; '),
  };
  const workspace = await http('/workspaces', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Reliability Fixture' }),
  });
  assert.equal(workspace.status, 201);
  const { id: workspaceId } = await workspace.json();
  const key = await http(`/workspaces/${workspaceId}/api-keys`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'reliability-fixture',
      scopes: [
        'workflows:read',
        'workflows:write',
        'runs:read',
        'runs:write',
        'approvals:read',
        'approvals:write',
      ],
    }),
  });
  assert.equal(key.status, 201);
  return createClient({
    baseUrl: `${origin}/api/v1`,
    apiKey: (await key.json()).secret,
    workspaceId,
    timeoutMs: 5000,
  });
}

async function publish(client, name, definition) {
  const { id } = await client.createWorkflow({ name });
  await client.publishWorkflowVersion(id, definition);
  return id;
}

async function terminal(client, runId) {
  return until('terminal run', async () => {
    const current = await client.getRun(runId);
    return (
      ['succeeded', 'failed', 'cancelled', 'needs_attention'].includes(current.status) && current
    );
  });
}

async function interruptPostgres(client, basicWorkflowId) {
  const identities = ['api', 'worker'].map(processIdentity);
  const blocker = spawn(
    'docker',
    [
      ...composeArgs,
      ...psqlArgs,
      'BEGIN; LOCK TABLE tasks IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(45); COMMIT;',
    ],
    {
      cwd: root,
      env: composeEnv,
      stdio: 'ignore',
    },
  );
  try {
    await until(
      'in-flight worker query waiting on PostgreSQL lock',
      () =>
        Number(
          compose(
            ...psqlArgs,
            `
      SELECT count(*) FROM pg_stat_activity
      WHERE application_name = 'reliability-worker' AND wait_event_type = 'Lock';
    `,
          ).trim(),
        ) > 0,
    );
    const started = performance.now();
    compose('stop', '-t', '2', 'postgres');
    await ready(503);
    const live = await http('/health/live');
    assert.equal(live.status, 200);
    await live.body?.cancel();
    compose('start', 'postgres');
    await ready();
    const { run } = await client.startRun(basicWorkflowId);
    assert.equal((await terminal(client, run.id)).status, 'succeeded');
    assert.deepEqual(['api', 'worker'].map(processIdentity), identities);
    report('postgres-interruption-and-live-process-recovery', started, {
      hadBlockedWorkerQuery: true,
      readinessDuringOutage: 503,
      livenessDuringOutage: 200,
      readinessAfterRestart: 200,
      sameApiAndWorkerProcesses: true,
      subsequentRun: 'succeeded',
    });
  } finally {
    if (blocker.exitCode === null) blocker.kill();
  }
}

async function restartAndReconnect(client, runId, approvalId) {
  const controller = new AbortController();
  const snapshots = new Set();
  const events = [];
  const reconnectCursors = [];
  let streamFailure;
  const stream = client
    .streamRun(runId, {
      signal: controller.signal,
      stopOnTerminal: false,
      connectTimeoutMs: 3000,
      reconnect: { maxAttempts: 40, baseDelayMs: 100, maxDelayMs: 1000 },
      onSnapshot: (_snapshot, requestId) => snapshots.add(requestId),
      onEvent: (event) => events.push(event),
      onReconnect: (_attempt, cursor) => reconnectCursors.push(cursor),
    })
    .catch((error) => {
      streamFailure = error;
    });
  try {
    await until('initial SSE approval event', () =>
      events.some((event) => event.type === 'approval_requested'),
    );
    assert.equal(snapshots.size, 1);
    const cursor = events.at(-1).id;
    const previousApi = processIdentity('api');
    const started = performance.now();
    compose('restart', 'api');
    await until('snapshot from restarted API', () => snapshots.size > 1 || streamFailure);
    assert.equal(streamFailure, undefined);
    assert.notEqual(processIdentity('api'), previousApi);
    assert(reconnectCursors.includes(cursor));
    const reconnectedMs = Math.round(performance.now() - started);
    assert.equal((await client.getApproval(approvalId)).status, 'pending');
    compose('restart', 'worker');
    assert.equal((await client.getApproval(approvalId)).status, 'pending');
    const decision = {
      decision: 'approve',
      reason: 'Fixture reviewed after restart.',
      idempotencyKey: randomUUID(),
    };
    assert.equal((await client.decideApproval(approvalId, decision)).status, 'approved');
    assert.equal((await terminal(client, runId)).status, 'succeeded');
    await until('post-restart approval on original SDK subscription', () =>
      events.some((event) => event.type === 'approval_approved'),
    );
    assert(
      events.every(
        (event, index) => index === 0 || BigInt(event.id) > BigInt(events[index - 1].id),
      ),
    );
    report('api-worker-restart-and-sdk-sse-reconnect', started, {
      reconnectedMs,
      reconnects: reconnectCursors.length,
      snapshots: snapshots.size,
      orderedEvents: events.length,
      approval: 'approved',
      run: 'succeeded',
    });
  } finally {
    controller.abort();
    await stream;
  }
}

async function crashWithReservation(client) {
  const fixturePort = 8799;
  await writeEnvironment({
    OPENAI_API_KEY: `local_fixture_${randomUUID()}`,
    OPENAI_BASE_URL: `http://127.0.0.1:${fixturePort}/v1`,
    LLM_CREDENTIAL_WORKSPACE_IDS: client.workspaceId,
  });
  compose('up', '-d', '--force-recreate', '--no-build', '--no-deps', 'worker');
  // Run a loopback-only deterministic wire fixture inside the owned worker
  // container. Its model endpoint receives the request and stalls until killed.
  compose(
    'exec',
    '-d',
    '-T',
    'worker',
    'node',
    '--input-type=module',
    '-e',
    `
    import { createServer } from 'node:http';
    let requests = 0;
    createServer((request, response) => {
      if (request.method === 'POST' && request.url === '/v1/chat/completions') {
        request.on('end', () => { requests += 1; });
        request.resume();
        return;
      }
      response.end(String(requests));
    }).listen(${fixturePort}, '127.0.0.1');
  `,
  );
  const fixtureCount = () =>
    Number(
      compose(
        'exec',
        '-T',
        'worker',
        'node',
        '--input-type=module',
        '-e',
        `
    const response = await fetch('http://127.0.0.1:${fixturePort}/count', { signal: AbortSignal.timeout(2000) });
    console.log(await response.text());
  `,
      ).trim(),
    );
  await until('wire fixture listening', () => fixtureCount() === 0);
  const workflowId = await publish(client, 'Crash after model budget reservation', {
    schemaVersion: '1',
    nodes: [
      {
        id: 'call',
        type: 'llm',
        outputs: ['text'],
        retry: { maxAttempts: 2, backoffSeconds: 0 },
        config: {
          provider: 'openai',
          model: 'wire-fixture',
          prompt: 'Synthetic fixture.',
          maxOutputTokens: 30,
        },
      },
    ],
  });
  const { run } = await client.startRun(workflowId, {
    budget: { tokenLimit: 1000, modelCallLimit: 2 },
  });
  await until('wire fixture received model request', () => fixtureCount() === 1);
  const before = await client.getBudget(run.id);
  const [reservation] = await client.listBudgetReservations(run.id);
  assert(before.reservedTokens > 0);
  assert.equal(reservation.status, 'reserved');
  const priorWorker = processIdentity('worker');
  const started = performance.now();
  compose('kill', '-s', 'SIGKILL', 'worker');
  compose('start', 'worker');
  const finished = await terminal(client, run.id);
  assert.equal(finished.status, 'needs_attention');
  assert.notEqual(processIdentity('worker'), priorWorker);
  const budget = await client.getBudget(run.id);
  const reservations = await client.listBudgetReservations(run.id);
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].id, reservation.id);
  assert.equal(reservations[0].status, 'unknown');
  assert.equal(budget.reservedTokens, 0);
  assert.equal(budget.usedTokens, before.reservedTokens);
  assert.equal(budget.modelCalls, 1);
  assert.equal((await client.listTasks(run.id))[0].attemptCount, 1);
  report('worker-crash-after-provider-dispatch', started, {
    fixtureRequestsBeforeCrash: 1,
    admittedModelCalls: 1,
    attempts: 1,
    run: finished.status,
    reservation: reservations[0].status,
    admittedTokens: before.reservedTokens,
    reservedTokens: budget.reservedTokens,
    accountedTokens: budget.usedTokens,
  });
}

try {
  await writeEnvironment();
  if (reusableImages === undefined) {
    run('sh', ['scripts/selfhosted-build.sh'], { ...composeEnv, ...settings }, 720_000);
  }
  const migrateStarted = performance.now();
  const firstMigration = compose('run', '--rm', 'migrate');
  const secondMigration = compose('run', '--rm', 'migrate');
  const applied = firstMigration
    .split('\n')
    .filter((line) => /^Up \S+: Success$/i.test(line)).length;
  assert(applied > 0);
  assert.match(secondMigration, /No migrations to execute\./);
  report('repeat-migration', migrateStarted, { applied, repeated: 'no pending migrations' });
  compose('up', '-d', '--no-build');
  await ready();
  const client = await makeClient();
  const basicWorkflowId = await publish(client, 'Recovery check', basicWorkflow);
  const riskWorkflowId = await publish(client, 'Approval persistence', githubPrRiskWorkflow);
  const { run: gated } = await client.startRun(riskWorkflowId, {
    input: { repository: 'resumable/demo', pullNumber: 42, useFixture: true },
    budget: { tokenLimit: 8000, modelCallLimit: 1, toolCallLimit: 1 },
  });
  const approval = await until('pending approval', async () =>
    (await client.listApprovals({ status: 'pending' })).find((item) => item.runId === gated.id),
  );
  const beforeBudget = await client.getBudget(gated.id);
  assert.equal(beforeBudget.modelCalls, 1);
  assert.equal(beforeBudget.reservedTokens, 0);
  assert(beforeBudget.usedTokens > 0);
  await interruptPostgres(client, basicWorkflowId);
  assert.deepEqual(await client.getBudget(gated.id), beforeBudget);
  assert.equal((await client.getApproval(approval.id)).status, 'pending');
  await restartAndReconnect(client, gated.id, approval.id);

  const before = await client.getRun(gated.id);
  const beforeDecision = await client.getApproval(approval.id);
  const beforeLedger = await client.listBudgetReservations(gated.id);
  const restartStarted = performance.now();
  compose('down');
  compose('up', '-d', '--no-build');
  await ready();
  assert.deepEqual(await client.getRun(gated.id), before);
  assert.deepEqual(await client.getApproval(approval.id), beforeDecision);
  assert.deepEqual(await client.getBudget(gated.id), beforeBudget);
  assert.deepEqual(await client.listBudgetReservations(gated.id), beforeLedger);
  report('packaged-restart-and-volume-recovery', restartStarted, {
    run: before.status,
    approval: beforeDecision.status,
    persistedBudgetTokens: beforeBudget.usedTokens,
    immutableReservationRows: beforeLedger.length,
  });
  await crashWithReservation(client);
} catch (error) {
  console.error(JSON.stringify({ verdict: 'fail', message: error.message }));
  process.exitCode = 1;
} finally {
  try {
    // Only this random throwaway Compose project and its volume belong to the harness.
    compose('down', '--volumes', '--remove-orphans');
    if (reusableImages === undefined) {
      for (const name of ['RESUMABLE_API_IMAGE', 'RESUMABLE_WORKER_IMAGE', 'RESUMABLE_WEB_IMAGE']) {
        try {
          run('docker', ['image', 'rm', settings[name]]);
        } catch {
          // A failed build can leave no tag.
        }
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
