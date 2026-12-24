#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { availableParallelism, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createDatabase, migrateToLatest } from '../packages/database/dist/index.js';
import { createClient, transformNode } from '../packages/sdk/dist/index.js';
import { basicWorkflow, llmWorkflow, agentWorkflow } from '../examples/sdk/dist/definitions.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const postgresImage =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const container = 'resumable-bench-' + process.pid + '-' + randomUUID().slice(0, 8);
const repetitions = integer('RESUMABLE_BENCH_REPETITIONS', 2, 1, 5);
const concurrentRuns = integer('RESUMABLE_BENCH_RUNS', 36, 8, 120);
const apiRequests = integer('RESUMABLE_BENCH_API_REQUESTS', 240, 24, 2000);
const subscribers = integer('RESUMABLE_BENCH_SSE', 24, 1, 40);
const slots = 2;
const apiPoolMax = 10;
const workerPoolMax = 4;
const sampleMs = 100;
const clientLanes = 8;
const terminal = ['succeeded', 'failed', 'cancelled', 'needs_attention'];
const children = new Set();
const childEnvironment = { PATH: process.env['PATH'], NODE_ENV: 'production', LOG_LEVEL: 'warn' };
const postgresSettings = { cpus: 2, memoryMiB: 768, maxConnections: 80, sharedBuffersMiB: 128 };
let database;
let api;
let client;
let databaseUrl;
let containerCreated = false;
let scratch;
let engineHost;

function integer(key, fallback, min, max) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(key + ' must be an integer between ' + min + ' and ' + max);
  }
  return value;
}

function command(binary, args, env = process.env) {
  return execFileSync(binary, args, { cwd: root, env, encoding: 'utf8', timeout: 90_000 }).trim();
}

function docker(...args) {
  const env = { ...process.env };
  delete env['DOCKER_CONTEXT'];
  return command('docker', ['--host', engineHost, ...args], env);
}

async function retry(label, predicate, timeoutMs = 20_000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await wait(50);
  }
  throw new Error('Timed out waiting for ' + label);
}

function launch(path, env) {
  const child = spawn(process.execPath, [join(root, path)], {
    cwd: scratch,
    env: { ...childEnvironment, DATABASE_URL: databaseUrl, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  let lastOutput = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      lastOutput = (lastOutput + chunk.toString()).slice(-8_000);
    });
  }
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve({ code: 1, signal: null }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  child.done = exited;
  child.failure = () => lastOutput;
  return child;
}

async function stop(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  const deadline = setTimeout(() => child.kill('SIGKILL'), 6_000);
  try {
    return await child.done;
  } finally {
    clearTimeout(deadline);
    children.delete(child);
  }
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function apiRequest(base, path, body, headers = {}) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(path + ' returned ' + response.status);
  return { body: await response.json(), headers: response.headers };
}

async function provision() {
  // The benchmark belongs to this host and a fresh database only.
  const explicitContext = process.env['DOCKER_CONTEXT'];
  engineHost =
    (!explicitContext && process.env['DOCKER_HOST']) ||
    command('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!engineHost.startsWith('unix://')) throw new Error('A local Unix Docker socket is required.');
  scratch = await mkdtemp(join(tmpdir(), 'resumable-bench-'));
  const databasePassword = randomUUID();
  const env = { ...process.env, POSTGRES_PASSWORD: databasePassword };
  delete env['DOCKER_CONTEXT'];
  command(
    'docker',
    [
      '--host',
      engineHost,
      'run',
      '--detach',
      '--name',
      container,
      '--publish',
      '127.0.0.1::5432',
      '--cpus',
      String(postgresSettings.cpus),
      '--memory',
      postgresSettings.memoryMiB + 'm',
      '--env',
      'POSTGRES_PASSWORD',
      '--env',
      'POSTGRES_DB=resumable',
      postgresImage,
      '-c',
      'max_connections=' + postgresSettings.maxConnections,
      '-c',
      'shared_buffers=' + postgresSettings.sharedBuffersMiB + 'MB',
    ],
    env,
  );
  containerCreated = true;
  const connection = docker('port', container, '5432/tcp').split('\n')[0];
  const port = Number(connection.split(':').at(-1));
  databaseUrl = 'postgres://postgres:' + databasePassword + '@127.0.0.1:' + port + '/resumable';
  await retry('PostgreSQL network readiness', async () => {
    try {
      docker(
        'exec',
        container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        'resumable',
      );
      return true;
    } catch {
      return false;
    }
  });
  database = createDatabase(
    { connectionString: databaseUrl, poolMax: 2, connectionTimeoutMs: 2_000, idleTimeoutMs: 1_000 },
    { applicationName: 'resumable-benchmark-sampler', onPoolError: () => {} },
  );
  await migrateToLatest(database.db);
  const apiPort = String(await freePort());
  const base = 'http://127.0.0.1:' + apiPort + '/api/v1';
  api = launch('apps/api/dist/main.js', {
    HOST: '127.0.0.1',
    PORT: apiPort,
    DATABASE_POOL_MAX: String(apiPoolMax),
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'false',
  });
  await retry('API readiness', async () => {
    if (api.exitCode !== null) throw new Error('API stopped: ' + api.failure());
    const response = await fetch(base + '/health/ready', {
      signal: AbortSignal.timeout(1_000),
    }).catch(() => undefined);
    return response?.ok;
  });
  const registration = await apiRequest(base, '/auth/register', {
    email: 'benchmark@example.test',
    displayName: 'Benchmark runner',
    password: 'Synthetic benchmark account only',
  });
  const headers = {
    cookie: registration.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; '),
    'x-csrf-token': registration.body.csrfToken,
  };
  const workspace = await apiRequest(base, '/workspaces', { name: 'Benchmark' }, headers);
  const key = await apiRequest(
    base,
    '/workspaces/' + workspace.body.id + '/api-keys',
    {
      name: 'benchmark',
      scopes: ['workflows:read', 'workflows:write', 'runs:read', 'runs:write'],
    },
    headers,
  );
  client = createClient({ baseUrl: base, workspaceId: workspace.body.id, apiKey: key.body.secret });
  return { base, workspaceId: workspace.body.id, key: key.body.secret };
}

function fanOut(branches, type = 'transform', includeRoot = true) {
  const rootNode = transformNode('root', { outputs: ['result'] });
  const parallel = Array.from({ length: branches }, (_, index) => {
    const id = 'branch-' + index;
    const dependencies = includeRoot ? ['root'] : [];
    if (type === 'llm') {
      return {
        id,
        type,
        dependencies,
        config: {
          provider: 'simulated',
          model: 'mock-model',
          prompt: 'Deterministic budget benchmark.',
          maxOutputTokens: 64,
        },
        outputs: ['text'],
      };
    }
    return transformNode(id, { dependencies, outputs: ['result'] });
  });
  const merge = [];
  for (let offset = 0; offset < parallel.length; offset += 32) {
    const nodes = parallel.slice(offset, offset + 32);
    merge.push(
      transformNode('merge-' + offset, {
        dependencies: nodes.map((node) => node.id),
        outputs: ['result'],
      }),
    );
  }
  return {
    schemaVersion: '1',
    nodes: [
      ...(includeRoot ? [rootNode] : []),
      ...parallel,
      ...(merge.length === 1
        ? merge
        : [
            ...merge,
            transformNode('join', {
              dependencies: merge.map((node) => node.id),
              outputs: ['result'],
            }),
          ]),
    ],
  };
}

async function publish(name, definition) {
  const workflow = await client.createWorkflow({ name });
  await client.publishWorkflowVersion(workflow.id, definition);
  return workflow.id;
}

function quantiles(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const rank = (fraction) => rounded(sorted[Math.ceil(sorted.length * fraction) - 1]);
  return { samples: sorted.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99) };
}

function rounded(value) {
  return Number(value.toFixed(2));
}

async function parallel(count, fn) {
  let next = 0;
  const result = [];
  await Promise.all(
    Array.from({ length: Math.min(count, clientLanes) }, async () => {
      while (next < count) {
        const index = next++;
        result[index] = await fn(index);
      }
    }),
  );
  return result;
}

async function openWorkers(count) {
  const workers = Array.from({ length: count }, (_, index) =>
    launch('apps/worker/dist/main.js', {
      WORKER_ID: 'bench-worker-' + index,
      WORKER_CONCURRENCY: String(slots),
      DATABASE_POOL_MAX: String(workerPoolMax),
      WORKER_POLL_INTERVAL_MS: '50',
      WORKER_POLL_MAX_INTERVAL_MS: '500',
      WORKER_RECOVERY_INTERVAL_MS: '1000',
    }),
  );
  await wait(800);
  const failed = workers.find((worker) => worker.exitCode !== null);
  if (failed) throw new Error('Worker stopped: ' + failed.failure());
  return workers;
}

function failureCode(error) {
  return error?.status === undefined ? String(error?.name ?? 'Error') : String(error.status);
}

async function apiLoad(workers, count) {
  return observe(workers, async () => {
    const start = performance.now();
    const requests = await parallel(count, async () => {
      const startedAt = performance.now();
      try {
        await client.listRuns({ limit: 1 });
        return { ms: performance.now() - startedAt };
      } catch (error) {
        return { failure: failureCode(error) };
      }
    });
    const elapsed = performance.now() - start;
    const durations = requests.filter((request) => request.ms !== undefined);
    return {
      wallMs: rounded(elapsed),
      ok: durations.length,
      failed: requests.length - durations.length,
      failureCodes: requests.flatMap((request) => (request.failure ? [request.failure] : [])),
      requestsPerSecond: rounded((durations.length * 1000) / elapsed),
      latencyMs: quantiles(durations.map((request) => request.ms)),
    };
  });
}

async function submit(workflowId, count, budget) {
  const started = performance.now();
  const results = await parallel(count, async () => {
    const before = performance.now();
    try {
      const run = await client.startRun(workflowId, { input: {}, budget });
      return { id: run.run.id, ms: performance.now() - before };
    } catch (error) {
      return { failure: failureCode(error) };
    }
  });
  return {
    results,
    creationMs: performance.now() - started,
    ids: results.flatMap((entry) => (entry.id ? [entry.id] : [])),
  };
}

async function runRows(ids) {
  if (ids.length === 0) return [];
  const { rows } = await database.pool.query(
    'select id,status,created_at,finished_at from workflow_runs where id=any($1::uuid[])',
    [ids],
  );
  return rows;
}

async function finishBatch(ids) {
  const deadline = performance.now() + 20_000;
  let rows;
  do {
    rows = await runRows(ids);
    if (rows.every((row) => terminal.includes(row.status))) break;
    await wait(35);
  } while (performance.now() < deadline);
  return rows;
}

async function batch(workers, workflowId, count, budget) {
  return observe(workers, async () => {
    const start = performance.now();
    const { ids, results, creationMs } = await submit(workflowId, count, budget);
    const rows = await finishBatch(ids);
    const elapsed = performance.now() - start;
    const statuses = {};
    const runtimeMs = [];
    for (const row of rows) {
      statuses[row.status] = (statuses[row.status] ?? 0) + 1;
      if (row.finished_at) runtimeMs.push(row.finished_at.getTime() - row.created_at.getTime());
    }
    const { rows: evidence } = await database.pool.query(
      "select task_id,type,created_at from execution_events where run_id=any($1::uuid[]) and type in ('task_ready','task_claimed') order by id",
      [ids],
    );
    const ready = new Map();
    const queue = [];
    let claims = 0;
    for (const event of evidence) {
      if (event.type === 'task_ready') ready.set(event.task_id, event.created_at.getTime());
      else {
        claims += 1;
        if (ready.has(event.task_id))
          queue.push(event.created_at.getTime() - ready.get(event.task_id));
      }
    }
    const { rows: eventCounts } = await database.pool.query(
      'select count(*)::int as count from execution_events where run_id=any($1::uuid[])',
      [ids],
    );
    let budgetOutcomes;
    if (budget?.modelCallLimit !== undefined) {
      const [accounted, succeeded, rejected, attention] = await Promise.all([
        database.pool.query('select model_calls from run_budgets where run_id=any($1::uuid[])', [
          ids,
        ]),
        database.pool.query(
          "select count(*)::int as count from execution_model_calls where run_id=any($1::uuid[]) and status='succeeded'",
          [ids],
        ),
        database.pool.query(
          "select count(*)::int as count from tasks where run_id=any($1::uuid[]) and error->>'code'='BUDGET_MODEL_CALL_LIMIT'",
          [ids],
        ),
        database.pool.query(
          `select coalesce(calls.status, 'no_receipt') as receipt_state,
             count(distinct attempts.id)::int as count
           from task_attempts attempts
           left join execution_model_calls calls on calls.attempt_id=attempts.id
           where attempts.run_id=any($1::uuid[]) and attempts.state='unknown_outcome'
           group by coalesce(calls.status, 'no_receipt')`,
          [ids],
        ),
      ]);
      budgetOutcomes = {
        callsPerRun: accounted.rows.map((row) => row.model_calls),
        successfulCalls: succeeded.rows[0].count,
        rejectedTasks: rejected.rows[0].count,
        unknownAttemptsByReceipt: Object.fromEntries(
          attention.rows.map((row) => [row.receipt_state, row.count]),
        ),
      };
    }
    const samples = results.flatMap((entry) => (entry.ms === undefined ? [] : [entry.ms]));
    return {
      wallMs: rounded(elapsed),
      creationMs: rounded(creationMs),
      submitted: ids.length,
      failedRequests: count - ids.length,
      failureCodes: results.flatMap((result) => (result.failure ? [result.failure] : [])),
      incomplete: ids.length - runtimeMs.length,
      statuses,
      runCreationPerSecond: rounded((ids.length * 1000) / creationMs),
      runCreationLatencyMs: quantiles(samples),
      taskClaims: claims,
      taskClaimsPerSecond: rounded((claims * 1000) / elapsed),
      completedPerSecond: rounded((runtimeMs.length * 1000) / elapsed),
      eventCount: eventCounts[0].count,
      ...(budgetOutcomes === undefined ? {} : { budgetOutcomes }),
      queueWaitMs: quantiles(queue),
      endToEndMs: quantiles(runtimeMs),
      sampleRunId: ids[0],
    };
  });
}

async function measureSse(fixture, workers, workflowId) {
  const run = await client.startRun(workflowId, { input: {} });
  await retry('approval wait', async () =>
    (await client.listTasks(run.run.id)).find((task) => task.status === 'waiting_approval'),
  );
  return observe(workers, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    const path = '/workspaces/' + fixture.workspaceId + '/runs/' + run.run.id + '/stream';
    try {
      const start = performance.now();
      const responses = await Promise.allSettled(
        Array.from({ length: subscribers }, async () => {
          const response = await fetch(fixture.base + path, {
            headers: { authorization: 'Bearer ' + fixture.key },
            signal: controller.signal,
          });
          return { response, ms: performance.now() - start };
        }),
      );
      const accepted = responses.flatMap((entry) =>
        entry.status === 'fulfilled' && entry.value.response.ok ? [entry.value] : [],
      );
      const limited = responses.filter(
        (entry) => entry.status === 'fulfilled' && entry.value.response.status === 429,
      ).length;
      for (const entry of responses) {
        if (entry.status === 'fulfilled' && !entry.value.response.ok) {
          await entry.value.response.body?.cancel();
        }
      }
      // Drain each HTTP stream as a real reader during the measurement interval.
      let disconnectedEarly = 0;
      const drainers = accepted.map(async ({ response }) => {
        try {
          for await (const chunk of response.body) void chunk;
        } catch {
          // Closing the measurement aborts each reader.
        } finally {
          if (!controller.signal.aborted) disconnectedEarly += 1;
        }
      });
      await wait(2_000);
      controller.abort();
      await Promise.all(drainers);
      return {
        wallMs: rounded(performance.now() - start),
        holdMs: 2_000,
        requested: subscribers,
        accepted: accepted.length,
        limited,
        otherFailures: subscribers - accepted.length - limited,
        disconnectedEarly,
        responseHeaderMs: quantiles(accepted.map((entry) => entry.ms)),
      };
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  });
}

async function proc(pid) {
  if (platform() !== 'linux') return null;
  try {
    const [stat, status] = await Promise.all([
      readFile('/proc/' + pid + '/stat', 'utf8'),
      readFile('/proc/' + pid + '/status', 'utf8'),
    ]);
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return {
      ticks: Number(fields[11]) + Number(fields[12]),
      rssKiB: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0),
    };
  } catch {
    return null;
  }
}

async function sample(processes) {
  const [pg, samples] = await Promise.all([
    database.pool.query(`
      select count(*)::int as connections,
        count(*) filter (where state = 'active')::int as active,
        count(*) filter (where wait_event_type = 'Lock')::int as lock_waiters,
        count(*) filter (where wait_event = 'advisory')::int as advisory_waiters
      from pg_stat_activity
      where datname = current_database() and application_name != 'resumable-benchmark-sampler'
    `),
    Promise.all(processes.map((process) => proc(process.pid))),
  ]);
  return { pg: pg.rows[0], samples };
}

async function observe(workers, measure) {
  const processes = [api, ...workers];
  const measurements = [await sample(processes)];
  const controller = new AbortController();
  const sampler = (async () => {
    while (!controller.signal.aborted) {
      await wait(sampleMs, undefined, { signal: controller.signal }).catch(() => {});
      if (!controller.signal.aborted) measurements.push(await sample(processes));
    }
  })();
  let result;
  try {
    result = await measure();
  } finally {
    controller.abort();
    await sampler;
  }
  measurements.push(await sample(processes));
  const last = measurements.at(-1).samples;
  const before = measurements[0].samples;
  const totalWorkerRss = (entry) =>
    entry.samples.slice(1).reduce((sum, metrics) => sum + (metrics?.rssKiB ?? 0), 0);
  const available = before.every(Boolean) && last.every(Boolean);
  const tickDelta = (index) => last[index].ticks - before[index].ticks;
  return {
    ...result,
    resources: {
      samples: measurements.length,
      postgresConnectionsPeak: Math.max(...measurements.map((value) => value.pg.connections)),
      postgresActivePeak: Math.max(...measurements.map((value) => value.pg.active)),
      postgresLockWaitersPeak: Math.max(...measurements.map((value) => value.pg.lock_waiters)),
      postgresAdvisoryWaitersPeak: Math.max(
        ...measurements.map((value) => value.pg.advisory_waiters),
      ),
      postgresAdvisoryWaitSamples: measurements.filter((value) => value.pg.advisory_waiters > 0)
        .length,
      apiRssMiBPeak: available
        ? rounded(Math.max(...measurements.map((value) => value.samples[0]?.rssKiB ?? 0)) / 1024)
        : null,
      workerRssMiBPeak: available
        ? rounded(Math.max(...measurements.map(totalWorkerRss)) / 1024)
        : null,
      apiCpuSeconds: available ? rounded(tickDelta(0) / ticksPerSecond) : null,
      workerCpuSeconds: available
        ? rounded(workers.reduce((sum, _, index) => sum + tickDelta(index + 1), 0) / ticksPerSecond)
        : null,
    },
  };
}

const ticksPerSecond = platform() === 'linux' ? Number(command('getconf', ['CLK_TCK'])) : 0;

async function explain(query, params = []) {
  const { rows } = await database.pool.query(
    'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + query,
    params,
  );
  return rows[0]['QUERY PLAN'][0];
}

async function main() {
  const fixture = await provision();
  const [basic, fan, llm, agent, budget, wide, approval, claims] = await Promise.all(
    [
      ['A/C/D sequential', basicWorkflow],
      ['B 12 branches', fanOut(12)],
      ['E mock LLM', llmWorkflow],
      ['E mock agent', agentWorkflow],
      ['G budget contention', fanOut(8, 'llm')],
      ['H 64 branches', fanOut(64)],
      [
        'F SSE approval',
        {
          schemaVersion: '1',
          nodes: [
            {
              id: 'approval',
              type: 'human_approval',
              config: { instructions: 'Benchmark approval hold.' },
              outputs: ['approvalId'],
            },
          ],
        },
      ],
      ['Plan preparation', fanOut(64, 'transform', false)],
    ].map(([name, definition]) => publish(name, definition)),
  );
  const prepared = await submit(claims, 2);
  if (prepared.ids.length !== 2) throw new Error('Could not seed the claim plan.');
  await database.pool.query('ANALYZE tasks');
  const plans = {
    readyQueue: await explain(`
      select id,workspace_id,run_id,next_attempt_at::text,created_at::text
      from tasks
      where status in ('ready','retry_wait') and next_attempt_at <= clock_timestamp()
      order by next_attempt_at,created_at,id limit 20
    `),
  };

  const results = [];
  for (const count of [1, 2, 4]) {
    const workers = await openWorkers(count);
    try {
      if (count === 1) {
        const seed = await finishBatch(prepared.ids);
        if (seed.some((row) => row.status !== 'succeeded')) throw new Error('Plan runs failed.');
      }
      const warm = await batch(workers, basic, 4);
      if (warm.statuses.succeeded !== 4) throw new Error('Warmup runs failed.');
      if (count === 1) {
        const warmApi = await apiLoad(workers, 16);
        if (warmApi.failed !== 0) throw new Error('API warmup requests failed.');
      }
      for (let repetition = 1; repetition <= repetitions; repetition += 1) {
        const record = async (scenario, measure) => {
          const result = await measure();
          const sampleRunId = result.sampleRunId;
          if (scenario === 'H' && sampleRunId && plans.eventCursor === undefined) {
            await database.pool.query('ANALYZE execution_events');
            plans.eventCursor = await explain(
              `select id,task_id,type,created_at from execution_events
               where workspace_id=$1 and run_id=$2 and id>0 order by id limit 200`,
              [fixture.workspaceId, sampleRunId],
            );
          }
          delete result.sampleRunId;
          results.push({ scenario, workers: count, repetition, ...result });
          console.error(
            'Finished scenario ' + scenario + ', workers ' + count + ', repetition ' + repetition,
          );
          // Return non-zero at the end while preserving failure data. G expects an exhausted budget.
          if (
            result.failed ||
            result.failedRequests ||
            result.incomplete ||
            result.otherFailures ||
            result.disconnectedEarly ||
            (scenario === 'F' && result.accepted !== Math.min(subscribers, 20)) ||
            (scenario === 'G' &&
              (result.budgetOutcomes.callsPerRun.length !== result.submitted ||
                result.budgetOutcomes.callsPerRun.some((calls) => calls !== 1) ||
                result.budgetOutcomes.successfulCalls !== result.submitted ||
                result.budgetOutcomes.rejectedTasks < result.submitted)) ||
            (scenario === 'G'
              ? result.statuses.failed !== result.submitted
              : result.statuses && result.statuses.succeeded !== result.submitted)
          ) {
            process.exitCode = 1;
          }
        };
        if (count === 1) {
          await record('API', () => apiLoad(workers, apiRequests));
          await record('A', () => batch(workers, basic, 8));
          await record('B', () => batch(workers, fan, 12));
          await record('E LLM', () => batch(workers, llm, 12));
          await record('E agent', () => batch(workers, agent, 12));
          await record('F', () => measureSse(fixture, workers, approval));
        }
        await record('C/D', () => batch(workers, basic, concurrentRuns));
        if (count === 4) {
          await record('G', () => batch(workers, budget, 8, { modelCallLimit: 1 }));
        }
        await record('H', () => batch(workers, wide, 4));
      }
    } finally {
      const stopped = await Promise.all(workers.map(stop));
      if (stopped.some((worker) => worker.code !== 0)) process.exitCode = 1;
    }
  }
  const version = await database.pool.query('show server_version');
  console.log(
    JSON.stringify(
      {
        environment: {
          platform: platform(),
          kernel: release(),
          cpu: cpus()[0]?.model,
          availableCpu: availableParallelism(),
          hostMemoryMiB: Math.round(totalmem() / 1024 / 1024),
          node: process.version,
          docker: docker('version', '--format', '{{.Server.Version}}'),
          postgres: version.rows[0].server_version,
          postgresImage,
          postgresSettings,
        },
        parameters: {
          repetitions,
          concurrentRuns,
          apiRequests,
          clientLanes,
          subscribers,
          slotsPerWorker: slots,
          initialWorkerWarmupRuns: 4,
          apiWarmupRequests: 16,
          workerStartupMs: 800,
          workerPollMs: 50,
          workerMaximumPollMs: 500,
          workerRecoveryIntervalMs: 1000,
          apiPoolMax,
          workerPoolMax,
          sampleMs,
        },
        plans,
        results,
      },
      null,
      2,
    ),
  );
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await Promise.all([...children].map(stop));
  await database?.close();
  if (containerCreated) docker('rm', '--force', '--volumes', container);
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
}
