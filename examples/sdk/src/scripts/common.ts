import { randomUUID } from 'node:crypto';
import {
  createClient,
  type CreateRunInput,
  type ResumableClient,
  type RunSummary,
  type WorkflowDefinition,
} from '@resumable/sdk';

export function exampleClient(): ResumableClient {
  const baseUrl = process.env['RESUMABLE_BASE_URL'] ?? 'http://127.0.0.1:4000/api/v1';
  const apiKey = process.env['RESUMABLE_API_KEY'];
  const workspaceId = process.env['RESUMABLE_WORKSPACE_ID'];
  if (!apiKey || !workspaceId) {
    throw new Error(
      'Set RESUMABLE_API_KEY and RESUMABLE_WORKSPACE_ID (or use RESUMABLE_API_KEY_FILE with the CLI to obtain a key).',
    );
  }
  return createClient({ baseUrl, apiKey, workspaceId });
}

export async function publishAndStart(
  client: ResumableClient,
  definition: WorkflowDefinition,
  options: {
    name: string;
    input?: Record<string, unknown>;
    budget?: CreateRunInput['budget'];
    idempotencyKey?: string;
  },
): Promise<RunSummary> {
  const validation = await client.validateWorkflow(definition);
  if (!validation.valid) {
    throw new Error(`Workflow validation failed: ${JSON.stringify(validation.issues)}`);
  }
  const workflow = await client.createWorkflow({
    name: `${options.name} ${new Date().toISOString()}`,
    ...(definition.description !== undefined ? { description: definition.description } : {}),
  });
  const published = await client.publishWorkflowVersion(workflow.id, definition);
  const started = await client.startRun(workflow.id, {
    version: published.version.version,
    input: options.input ?? {},
    ...(options.budget !== undefined ? { budget: options.budget } : {}),
    idempotencyKey: options.idempotencyKey ?? randomUUID(),
  });
  return started.run;
}

export async function waitForTerminal(
  client: ResumableClient,
  runId: string,
  timeoutMs = 60_000,
): Promise<RunSummary> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await client.getRun(runId);
    if (['succeeded', 'failed', 'cancelled', 'needs_attention'].includes(run.status)) return run;
    if (Date.now() >= deadline) throw new Error(`Run ${runId} did not reach a terminal state.`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export async function waitForPendingApproval(
  client: ResumableClient,
  runId: string,
  timeoutMs = 60_000,
): Promise<{ id: string; status: string; runId: string } | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const approvals = await client.listApprovals({ status: 'pending', limit: 100 });
    const approval = approvals.find((item) => item.runId === runId);
    if (approval !== undefined) return approval;
    if (Date.now() >= deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export async function watch(
  client: ResumableClient,
  runId: string,
  options: { quiet?: boolean } = {},
): Promise<void> {
  await client.streamRun(runId, {
    onSnapshot: (snapshot) => {
      if (!options.quiet) {
        console.log(`run ${snapshot.run.status} event ${snapshot.lastEventId}`);
      }
    },
    onEvent: (event) => {
      if (!options.quiet) console.log(`  ${event.type}`);
    },
  });
}

export function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}
