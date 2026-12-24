import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { DatabaseClient } from '@resumable/database';
import type { WorkflowGraphSummary, WorkflowValidationIssue } from '@resumable/engine';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';
import { jsonbTextSize } from '../src/workflows/jsonb-text-size.js';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';
import {
  apiKeyHeaders,
  createWorkspace,
  jsonHeaders,
  register,
  sessionHeaders,
  type TestSession,
} from './helpers/auth-client.js';

const EXAMPLE_DEFINITION = JSON.parse(
  readFileSync(
    new URL('../../../examples/workflows/branching-approval.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;

interface WorkflowBody {
  id: string;
  name: string;
  versionCount: number;
  latestVersion: number | null;
}

async function createWorkflow(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  name: string,
): Promise<{ response: Response; body: WorkflowBody }> {
  const response = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/workflows`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ name, description: `${name} description` }),
  });
  return { response, body: (await response.json()) as WorkflowBody };
}

async function createVersion(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  workflowId: string,
  definition: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflowId}/versions`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ definition }),
  });
}

async function createApiKey(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  scopes: Array<'workflows:read' | 'workflows:write'>,
): Promise<string> {
  const response = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ name: `key-${scopes.join('-')}`, scopes }),
  });
  const body = (await response.json()) as { secret: string };
  expect(response.status).toBe(201);
  return body.secret;
}

describe('workflow definitions and immutable versions', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication();
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('saves invalid drafts, rejects stale writes and publishes the same revision once', async () => {
    const { baseUrl } = testApplication;
    const session = (await register(baseUrl)).session!;
    const workspace = await createWorkspace(baseUrl, session, 'Draft publication');
    const workspaceId = workspace.body['id'] as string;
    const { body: workflow } = await createWorkflow(baseUrl, session, workspaceId, 'Draft test');
    const url = `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.id}`;
    const draftUrl = `${url}/draft`;
    const layout = { outline: { x: 30, y: -40 } };
    const headers = jsonHeaders(session);
    const save = (definition: unknown, expectedRevision: number) =>
      fetch(draftUrl, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ definition, expectedRevision, layout, sourceVersion: null }),
      });
    const publish = (expectedRevision: number, expectedHead: number | null) =>
      fetch(`${draftUrl}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ expectedRevision, expectedHead }),
      });
    expect(await (await fetch(draftUrl, { headers })).json()).toEqual({ draft: null, head: null });
    const invalid = { schemaVersion: '1', nodes: [] };
    const first = await save(invalid, 0);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ draft: { definition: invalid, revision: 1 } });
    expect((await publish(1, null)).status).toBe(400);

    const candidates = await Promise.all([
      save(EXAMPLE_DEFINITION, 1),
      save(EXAMPLE_DEFINITION, 1),
    ]);
    expect(candidates.map((response) => response.status).sort()).toEqual([200, 409]);
    const key = await createApiKey(baseUrl, session, workspaceId, [
      'workflows:read',
      'workflows:write',
    ]);
    expect((await fetch(draftUrl, { headers: apiKeyHeaders(key) })).status).toBe(403);
    const outsider = (await register(baseUrl)).session!;
    expect((await fetch(draftUrl, { headers: sessionHeaders(outsider) })).status).toBe(403);

    const legacy = await createVersion(
      baseUrl,
      session,
      workspaceId,
      workflow.id,
      EXAMPLE_DEFINITION,
    );
    expect(legacy.status).toBe(201);
    expect((await publish(2, null)).status).toBe(409);
    const publications = await Promise.all([publish(2, 1), publish(2, 1)]);
    expect(publications.map((response) => response.status)).toEqual([201, 201]);
    const [published, repeated] = await Promise.all(
      publications.map((response) => response.json()),
    );
    expect(published).toEqual(repeated);
    const version = await fetch(`${url}/versions/2`, { headers });
    const legacyVersion = await fetch(`${url}/versions/1`, { headers });
    const prior = (await legacyVersion.json()) as { definitionHash: string };
    expect(prior).not.toHaveProperty('layout');
    expect(await version.json()).toMatchObject({
      version: 2,
      layout,
      definitionHash: prior.definitionHash,
    });

    const recovered = await (await fetch(draftUrl, { headers })).json();
    expect(recovered).toMatchObject({ head: 2, draft: { sourceVersion: 2, revision: 3 } });
    const visualDefinition = { ...EXAMPLE_DEFINITION, description: 'Visual editor revision' };
    const externalDefinition = { ...EXAMPLE_DEFINITION, description: 'Programmatic version' };
    expect((await save(visualDefinition, 3)).status).toBe(200);
    const [visual, external] = await Promise.all([
      publish(4, 2),
      createVersion(baseUrl, session, workspaceId, workflow.id, externalDefinition),
    ]);
    expect(external.status).toBe(201);
    expect([201, 409]).toContain(visual.status);
    const externalBody = (await external.json()) as { version: { version: number } };
    const externalVersion = externalBody.version.version;
    expect(externalVersion).toBe(visual.status === 201 ? 4 : 3);
    expect(
      await (await fetch(`${url}/versions/${externalVersion}`, { headers })).json(),
    ).toMatchObject({ definition: externalDefinition });
    if (visual.status === 201) {
      expect(await visual.json()).toMatchObject({ version: { version: 3 } });
      expect(await (await fetch(`${url}/versions/3`, { headers })).json()).toMatchObject({
        definition: visualDefinition,
        layout,
      });
    } else {
      expect(await visual.json()).toMatchObject({ message: 'The published head changed.' });
      expect(await (await fetch(draftUrl, { headers })).json()).toMatchObject({
        draft: { definition: visualDefinition, revision: 4 },
        head: 3,
      });
    }
    const listed = (await (await fetch(`${url}/versions`, { headers })).json()) as Array<{
      version: number;
    }>;
    expect(listed.map(({ version }) => version)).toEqual(
      visual.status === 201 ? [4, 3, 2, 1] : [3, 2, 1],
    );
    expect(await (await publish(2, 1)).json()).toEqual(published);
    expect((await publish(2, null)).status).toBe(409);
    const database = testApplication.app.get<DatabaseClient>(DATABASE_CLIENT);
    await expect(
      sql`UPDATE workflow_version_layouts SET layout = '{}' WHERE workflow_id = ${workflow.id}`.execute(
        database.db,
      ),
    ).rejects.toThrow('workflow versions are immutable');
  });

  it('creates, lists, and retrieves workflow metadata', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Workflow metadata');
    const workspaceId = workspace.body['id'] as string;

    const created = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Research brief',
    );
    expect(created.response.status).toBe(201);
    expect(created.body).toEqual(
      expect.objectContaining({ name: 'Research brief', versionCount: 0, latestVersion: null }),
    );

    const duplicate = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Research brief',
    );
    expect(duplicate.response.status).toBe(409);

    const list = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows`,
      { headers: sessionHeaders(session) },
    );
    const listBody = (await list.json()) as WorkflowBody[];
    expect(list.status).toBe(200);
    expect(listBody).toEqual([expect.objectContaining({ id: created.body.id })]);

    const detail = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${created.body.id}`,
      { headers: sessionHeaders(session) },
    );
    const detailBody = (await detail.json()) as WorkflowBody;
    expect(detail.status).toBe(200);
    expect(detailBody).toEqual(expect.objectContaining({ id: created.body.id }));
  });

  it('validates a definition without persisting it and reports graph metadata', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Validation');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Validation workflow',
    );

    const validation = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/definitions/validate`,
      {
        method: 'POST',
        headers: jsonHeaders(session),
        body: JSON.stringify({ definition: EXAMPLE_DEFINITION }),
      },
    );
    const validationBody = (await validation.json()) as {
      valid: boolean;
      graph: WorkflowGraphSummary;
    };

    expect(validation.status).toBe(200);
    expect(validationBody.valid).toBe(true);
    expect(validationBody.graph.topologicalOrder).toEqual([
      'outline',
      'draft',
      'fact_check',
      'review',
      'approval',
      'publish',
    ]);
    expect(validationBody.graph.roots).toEqual(['outline']);
    expect(validationBody.graph.terminals).toEqual(['publish']);

    const versions = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions`,
      { headers: sessionHeaders(session) },
    );
    expect(await versions.json()).toEqual([]);
  });

  it('rejects cycles and invalid node configurations without echoing input', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(
      testApplication.baseUrl,
      session,
      'Invalid definitions',
    );
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Invalid workflow',
    );

    const cycle = structuredClone(EXAMPLE_DEFINITION) as {
      nodes: Array<{ id: string; dependencies?: string[]; config: Record<string, unknown> }>;
    };
    cycle.nodes[0]!.dependencies = ['publish'];

    const cycleValidation = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/definitions/validate`,
      {
        method: 'POST',
        headers: jsonHeaders(session),
        body: JSON.stringify({ definition: cycle }),
      },
    );
    const cycleBody = (await cycleValidation.json()) as {
      valid: boolean;
      issues: WorkflowValidationIssue[];
    };
    expect(cycleValidation.status).toBe(200);
    expect(cycleBody.valid).toBe(false);
    expect(cycleBody.issues.some((issue) => issue.message.includes('cycle'))).toBe(true);

    const invalidConfig = structuredClone(EXAMPLE_DEFINITION) as {
      nodes: Array<{ config: Record<string, unknown> }>;
    };
    delete invalidConfig.nodes[0]!.config['model'];
    invalidConfig.nodes[0]!.config['prompt'] = 'SENTINEL-INVALID-PROMPT';
    invalidConfig.nodes[0]!.config['SENTINEL-UNKNOWN-KEY'] = true;

    const createInvalid = await createVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.body.id,
      invalidConfig,
    );
    const createInvalidBody = JSON.stringify(await createInvalid.json());

    expect(createInvalid.status).toBe(400);
    expect(createInvalidBody).not.toContain('SENTINEL-INVALID-PROMPT');
    expect(createInvalidBody).not.toContain('SENTINEL-UNKNOWN-KEY');
  });

  it('rejects excessively nested JSON with a safe validation response', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Deep nesting');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Deep workflow',
    );

    let nested: unknown = 'SENTINEL-DEEP-LEAF';
    for (let depth = 0; depth < 200; depth += 1) {
      nested = { next: nested };
    }

    const definition = {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          config: { tool: 'nested', parameters: { nested } },
        },
      ],
    };

    const validation = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/definitions/validate`,
      {
        method: 'POST',
        headers: jsonHeaders(session),
        body: JSON.stringify({ definition }),
      },
    );
    const validationBody = (await validation.json()) as { valid: boolean };
    expect(validation.status).toBe(200);
    expect(validationBody.valid).toBe(false);

    const created = await createVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.body.id,
      definition,
    );
    const createdBody = JSON.stringify(await created.json());
    expect(created.status).toBe(400);
    expect(createdBody).not.toContain('SENTINEL-DEEP-LEAF');
  });

  it('persists immutable versions and retrieves exact definitions', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Versioning');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Versioned workflow',
    );

    const created = await createVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.body.id,
      EXAMPLE_DEFINITION,
    );
    const createdBody = (await created.json()) as {
      version: { version: number; definitionHash: string };
      graph: WorkflowGraphSummary;
    };

    expect(created.status).toBe(201);
    expect(createdBody.version.version).toBe(1);
    expect(createdBody.version.definitionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(createdBody.graph.edgeCount).toBe(6);

    const list = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions`,
      { headers: sessionHeaders(session) },
    );
    const listBody = (await list.json()) as Array<Record<string, unknown>>;
    expect(listBody).toHaveLength(1);
    expect(listBody[0]).toEqual(expect.objectContaining({ version: 1 }));
    expect(JSON.stringify(listBody)).not.toContain('"definition"');

    const exact = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions/1`,
      { headers: sessionHeaders(session) },
    );
    const exactBody = (await exact.json()) as {
      definition: { nodes: Array<{ id: string }> };
    };
    expect(exact.status).toBe(200);
    expect(exactBody.definition.nodes.map((node) => node.id)).toEqual([
      'outline',
      'draft',
      'fact_check',
      'review',
      'approval',
      'publish',
    ]);

    const missing = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions/2`,
      { headers: sessionHeaders(session) },
    );
    expect(missing.status).toBe(404);
  });

  it('serializes concurrent version creation into unique sequential versions', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(
      testApplication.baseUrl,
      session,
      'Concurrent versions',
    );
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Concurrent versioned workflow',
    );

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        createVersion(testApplication.baseUrl, session, workspaceId, workflow.body.id, {
          ...EXAMPLE_DEFINITION,
          description: `Concurrent definition ${index}`,
        }),
      ),
    );

    expect(responses.map((response) => response.status)).toEqual([201, 201, 201, 201, 201]);

    const list = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions`,
      { headers: sessionHeaders(session) },
    );
    const listBody = (await list.json()) as Array<{ version: number }>;
    expect(listBody.map((row) => row.version).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);

    const detail = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}`,
      { headers: sessionHeaders(session) },
    );
    expect(await detail.json()).toEqual(
      expect.objectContaining({ versionCount: 5, latestVersion: 5 }),
    );
  });

  it('enforces the serialized definition payload limit', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Payload limit');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Oversized workflow',
    );

    const nodes = Array.from({ length: 8 }, (_, index) => ({
      id: `node_${index}`,
      type: 'llm',
      ...(index === 0 ? {} : { dependencies: [`node_${index - 1}`] }),
      config: {
        model: 'simulated-basic',
        prompt: `SENTINEL-LARGE-PROMPT-${'x'.repeat(9_000)}`,
      },
      outputs: [`out_${index}`],
    }));

    const response = await createVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.body.id,
      { schemaVersion: '1', nodes },
    );
    const body = JSON.stringify(await response.json());

    expect(response.status).toBe(400);
    expect(body).not.toContain('SENTINEL-LARGE-PROMPT');
  });

  it('accepts a valid definition near the engine byte limit despite JSONB formatting', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Near limit');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      session,
      workspaceId,
      'Near-limit workflow',
    );

    const parameters: Record<string, string> = {};
    for (let index = 0; index < 5_500; index += 1) {
      parameters[`p${index}`] = 'v';
    }

    const definition = {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          config: { tool: 'bulk', parameters },
        },
      ],
    };

    expect(Buffer.byteLength(JSON.stringify(definition), 'utf8')).toBeLessThan(65_536);
    const response = await createVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.body.id,
      definition,
    );
    expect(response.status).toBe(201);
  });

  it('hashes equivalent object orders identically across PostgreSQL round trips', async () => {
    const { baseUrl } = testApplication;
    const session = (await register(baseUrl)).session!;
    const workspace = await createWorkspace(baseUrl, session, 'Canonical hashes');
    const workspaceId = workspace.body['id'] as string;
    const { body: workflow } = await createWorkflow(baseUrl, session, workspaceId, 'Canonical');
    const first = {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          config: { tool: 'canonical', parameters: { z: [2, 1], '10': true, '2': false, a: 1 } },
        },
      ],
    };
    const second = {
      nodes: [
        {
          config: { parameters: { a: 1, '2': false, '10': true, z: [2, 1] }, tool: 'canonical' },
          type: 'tool',
          id: 'tool',
        },
      ],
      schemaVersion: '1',
    };
    const hashes = [];
    for (const definition of [first, second]) {
      const created = await createVersion(baseUrl, session, workspaceId, workflow.id, definition);
      expect(created.status).toBe(201);
      const { version } = (await created.json()) as {
        version: { version: number; definitionHash: string };
      };
      const retrieved = await fetch(
        `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.id}/versions/${version.version}`,
        { headers: sessionHeaders(session) },
      );
      expect(retrieved.status).toBe(200);
      expect(await retrieved.json()).toMatchObject({
        definition,
        definitionHash: version.definitionHash,
      });
      hashes.push(version.definitionHash);
    }
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes[1]).toBe(hashes[0]);
  });

  it('reports text PostgreSQL cannot represent as a validation error', async () => {
    const { baseUrl } = testApplication;
    const session = (await register(baseUrl)).session!;
    const workspace = await createWorkspace(baseUrl, session, 'Text compatibility');
    const workspaceId = workspace.body['id'] as string;
    const invalidName = await createWorkflow(baseUrl, session, workspaceId, 'Invalid\0name');
    expect(invalidName.response.status).toBe(400);

    const { body: workflow } = await createWorkflow(baseUrl, session, workspaceId, 'Valid name');
    const definition = { ...EXAMPLE_DEFINITION, description: 'Invalid\ud800text' };
    const preview = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/definitions/validate`,
      { method: 'POST', headers: jsonHeaders(session), body: JSON.stringify({ definition }) },
    );
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ valid: false });
    const publish = await createVersion(baseUrl, session, workspaceId, workflow.id, definition);
    expect(publish.status).toBe(400);
  });

  it('applies the JSONB size backstop consistently to preview and publication', async () => {
    const { baseUrl } = testApplication;
    const session = (await register(baseUrl)).session!;
    const workspace = await createWorkspace(baseUrl, session, 'JSONB size');
    const workspaceId = workspace.body['id'] as string;
    const { body: workflow } = await createWorkflow(
      baseUrl,
      session,
      workspaceId,
      'Storage budget',
    );
    const definition = {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          config: {
            tool: 'numbers',
            parameters: { samples: Array<number>(500).fill(Number.MIN_VALUE) },
          },
        },
      ],
    };
    expect(Buffer.byteLength(JSON.stringify(definition))).toBeLessThan(65_536);
    const client = testApplication.app.get<DatabaseClient>(DATABASE_CLIENT);
    const storedSize = await sql<{ bytes: number }>`
      SELECT octet_length(${JSON.stringify(definition)}::jsonb::text) AS bytes
    `.execute(client.db);
    expect(storedSize.rows[0]?.bytes).toBe(jsonbTextSize(definition));
    expect(storedSize.rows[0]?.bytes).toBeGreaterThan(131_072);
    const preview = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/definitions/validate`,
      { method: 'POST', headers: jsonHeaders(session), body: JSON.stringify({ definition }) },
    );
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      valid: false,
      issues: [{ path: [], message: 'Workflow definition exceeds storage limits.' }],
    });
    expect(
      (await createVersion(baseUrl, session, workspaceId, workflow.id, definition)).status,
    ).toBe(400);
  });

  it('prevents cross-workspace workflow access even with known identifiers', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const outsider = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Private workflows');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      owner,
      workspaceId,
      'Private workflow',
    );

    for (const path of [
      `/api/v1/workspaces/${workspaceId}/workflows`,
      `/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}`,
      `/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions`,
      `/api/v1/workspaces/${workspaceId}/workflows/${workflow.body.id}/versions/1`,
    ]) {
      const response = await fetch(`${testApplication.baseUrl}${path}`, {
        headers: sessionHeaders(outsider),
      });
      expect(response.status).toBe(403);
    }

    const create = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows`,
      {
        method: 'POST',
        headers: jsonHeaders(outsider),
        body: JSON.stringify({ name: 'Intrusion' }),
      },
    );
    expect(create.status).toBe(403);

    const version = await createVersion(
      testApplication.baseUrl,
      outsider,
      workspaceId,
      workflow.body.id,
      EXAMPLE_DEFINITION,
    );
    expect(version.status).toBe(403);

    const preview = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/definitions/validate`,
      {
        method: 'POST',
        headers: jsonHeaders(outsider),
        body: JSON.stringify({ definition: EXAMPLE_DEFINITION }),
      },
    );
    expect(preview.status).toBe(403);

    const ownWorkspace = await createWorkspace(testApplication.baseUrl, outsider, 'Own workflows');
    const ownWorkspaceId = ownWorkspace.body['id'] as string;
    const ownBase = `${testApplication.baseUrl}/api/v1/workspaces/${ownWorkspaceId}/workflows`;
    for (const suffix of ['', '/versions', '/versions/1']) {
      const response = await fetch(`${ownBase}/${workflow.body.id}${suffix}`, {
        headers: sessionHeaders(outsider),
      });
      expect(response.status).toBe(404);
    }
    const foreignVersion = await createVersion(
      testApplication.baseUrl,
      outsider,
      ownWorkspaceId,
      workflow.body.id,
      EXAMPLE_DEFINITION,
    );
    expect(foreignVersion.status).toBe(404);
  });

  it('invalidates an API key when its creator loses workspace membership', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const secondOwner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Key invalidation');
    const workspaceId = workspace.body['id'] as string;

    const added = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ email: secondOwner.user.email, role: 'owner' }),
      },
    );
    expect(added.status).toBe(201);

    const key = await createApiKey(testApplication.baseUrl, secondOwner, workspaceId, [
      'workflows:read',
    ]);

    const remove = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${secondOwner.user.id}`,
      { method: 'DELETE', headers: sessionHeaders(owner) },
    );
    expect(remove.status).toBe(204);

    const afterRemoval = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows`,
      { headers: apiKeyHeaders(key) },
    );
    expect(afterRemoval.status).toBe(401);
  });

  it('enforces API-key workspace binding and workflow scopes', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'API workflow scopes');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflow(
      testApplication.baseUrl,
      owner,
      workspaceId,
      'Scoped workflow',
    );

    const readKey = await createApiKey(testApplication.baseUrl, owner, workspaceId, [
      'workflows:read',
    ]);
    const writeKey = await createApiKey(testApplication.baseUrl, owner, workspaceId, [
      'workflows:write',
    ]);

    const readList = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows`,
      { headers: apiKeyHeaders(readKey) },
    );
    expect(readList.status).toBe(200);

    const readCreate = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows`,
      {
        method: 'POST',
        headers: apiKeyHeaders(readKey),
        body: JSON.stringify({ name: 'Read key cannot create' }),
      },
    );
    expect(readCreate.status).toBe(403);

    const writeCreate = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows`,
      {
        method: 'POST',
        headers: apiKeyHeaders(writeKey),
        body: JSON.stringify({ name: 'Write key workflow' }),
      },
    );
    const writeWorkflow = (await writeCreate.json()) as WorkflowBody;
    expect(writeCreate.status).toBe(201);

    const writeVersion = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${writeWorkflow.id}/versions`,
      {
        method: 'POST',
        headers: apiKeyHeaders(writeKey),
        body: JSON.stringify({ definition: EXAMPLE_DEFINITION }),
      },
    );
    expect(writeVersion.status).toBe(201);

    const otherWorkspace = await createWorkspace(
      testApplication.baseUrl,
      owner,
      'Another workspace',
    );
    const otherWorkspaceId = otherWorkspace.body['id'] as string;

    const mismatched = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${otherWorkspaceId}/workflows/${workflow.body.id}`,
      { headers: apiKeyHeaders(readKey) },
    );
    expect(mismatched.status).toBe(403);
  });
});
