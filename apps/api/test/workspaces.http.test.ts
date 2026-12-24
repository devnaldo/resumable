import { setTimeout as delay } from 'node:timers/promises';
import type { DatabaseClient } from '@resumable/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';
import {
  apiKeyHeaders,
  createWorkspace,
  jsonHeaders,
  register,
  sessionHeaders,
  type TestSession,
} from './helpers/auth-client.js';

async function addMember(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  email: string,
  role: 'owner' | 'member' = 'member',
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/members`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ email, role }),
  });
}

describe('workspaces and membership authorization', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication();
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('creates, lists, and retrieves workspace details', async () => {
    const owner = (await register(testApplication.baseUrl, { displayName: 'Owner' })).session!;
    const created = await createWorkspace(testApplication.baseUrl, owner, 'Product');
    const workspaceId = created.body['id'] as string;

    expect(created.response.status).toBe(201);
    expect(created.body['role']).toBe('owner');

    const list = await fetch(`${testApplication.baseUrl}/api/v1/workspaces`, {
      headers: sessionHeaders(owner),
    });
    const listBody = (await list.json()) as Array<{ id: string; name: string }>;
    expect(list.status).toBe(200);
    expect(listBody).toEqual([expect.objectContaining({ id: workspaceId, name: 'Product' })]);

    const detail = await fetch(`${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}`, {
      headers: sessionHeaders(owner),
    });
    const detailBody = (await detail.json()) as { id: string; role: string; name: string };
    expect(detail.status).toBe(200);
    expect(detailBody).toEqual(expect.objectContaining({ id: workspaceId, role: 'owner' }));
  });

  it('lets members read but not manage membership', async () => {
    const owner = (await register(testApplication.baseUrl, { displayName: 'Owner' })).session!;
    const member = (await register(testApplication.baseUrl, { displayName: 'Member' })).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Member access');
    const workspaceId = workspace.body['id'] as string;

    const added = await addMember(
      testApplication.baseUrl,
      owner,
      workspaceId,
      member.user.email,
      'member',
    );
    expect(added.status).toBe(201);

    const detail = await fetch(`${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}`, {
      headers: sessionHeaders(member),
    });
    expect(detail.status).toBe(200);

    const members = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members`,
      { headers: sessionHeaders(member) },
    );
    const membersBody = (await members.json()) as Array<{ email: string; role: string }>;
    expect(members.status).toBe(200);
    expect(membersBody).toHaveLength(2);
    expect(membersBody.find((row) => row.email === member.user.email)?.role).toBe('member');

    const forbiddenAdd = await addMember(
      testApplication.baseUrl,
      member,
      workspaceId,
      'another@example.com',
    );
    expect(forbiddenAdd.status).toBe(403);

    const forbiddenUpdate = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${member.user.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(member),
        body: JSON.stringify({ role: 'owner' }),
      },
    );
    expect(forbiddenUpdate.status).toBe(403);

    const forbiddenRemove = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${owner.user.id}`,
      { method: 'DELETE', headers: sessionHeaders(member) },
    );
    expect(forbiddenRemove.status).toBe(403);
  });

  it('prevents duplicate memberships and protects the last owner', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const member = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Owner protection');
    const workspaceId = workspace.body['id'] as string;

    expect(
      (await addMember(testApplication.baseUrl, owner, workspaceId, member.user.email)).status,
    ).toBe(201);
    expect(
      (await addMember(testApplication.baseUrl, owner, workspaceId, member.user.email)).status,
    ).toBe(409);

    const removeSelf = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${owner.user.id}`,
      { method: 'DELETE', headers: sessionHeaders(owner) },
    );
    expect(removeSelf.status).toBe(409);

    const demoteSelf = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${owner.user.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ role: 'member' }),
      },
    );
    expect(demoteSelf.status).toBe(409);
  });

  it('serializes concurrent ownership removals and retains one owner', async () => {
    const first = (await register(testApplication.baseUrl)).session!;
    const second = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, first, 'Concurrent owners');
    const workspaceId = workspace.body['id'] as string;

    expect(
      (await addMember(testApplication.baseUrl, first, workspaceId, second.user.email, 'owner'))
        .status,
    ).toBe(201);

    const [firstDemote, secondDemote] = await Promise.all([
      fetch(
        `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${first.user.id}`,
        {
          method: 'PATCH',
          headers: jsonHeaders(first),
          body: JSON.stringify({ role: 'member' }),
        },
      ),
      fetch(
        `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members/${second.user.id}`,
        {
          method: 'PATCH',
          headers: jsonHeaders(second),
          body: JSON.stringify({ role: 'member' }),
        },
      ),
    ]);

    expect([firstDemote.status, secondDemote.status].sort()).toEqual([200, 409]);

    const members = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members`,
      { headers: sessionHeaders(first) },
    );
    const membersBody = (await members.json()) as Array<{ role: string }>;
    expect(membersBody.filter((member) => member.role === 'owner')).toHaveLength(1);
  });

  it('prevents cross-workspace access when identifiers are known', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const outsider = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Private workspace');
    const workspaceId = workspace.body['id'] as string;

    for (const path of [
      `/api/v1/workspaces/${workspaceId}`,
      `/api/v1/workspaces/${workspaceId}/members`,
      `/api/v1/workspaces/${workspaceId}/api-keys`,
    ]) {
      const response = await fetch(`${testApplication.baseUrl}${path}`, {
        headers: sessionHeaders(outsider),
      });
      expect(response.status).toBe(403);
    }

    const add = await addMember(
      testApplication.baseUrl,
      outsider,
      workspaceId,
      outsider.user.email,
    );
    expect(add.status).toBe(403);

    const firstKey = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ name: 'Private key', scopes: ['workflows:read'] }),
      },
    );
    expect(firstKey.status).toBe(201);
    const { apiKey } = (await firstKey.json()) as { apiKey: { id: string } };
    const workspaceUrl = `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}`;
    const target = `${workspaceUrl}/members/${owner.user.id}`;
    const denied = await Promise.all([
      fetch(target, {
        method: 'PATCH',
        headers: jsonHeaders(outsider),
        body: JSON.stringify({ role: 'member' }),
      }),
      fetch(target, { method: 'DELETE', headers: sessionHeaders(outsider) }),
      fetch(`${workspaceUrl}/api-keys`, {
        method: 'POST',
        headers: jsonHeaders(outsider),
        body: JSON.stringify({ name: 'Other key', scopes: ['workflows:read'] }),
      }),
      fetch(`${workspaceUrl}/api-keys/${apiKey.id}`, {
        method: 'DELETE',
        headers: sessionHeaders(outsider),
      }),
    ]);
    expect(denied.map((response) => response.status)).toEqual([403, 403, 403, 403]);

    const outsiderList = await fetch(`${testApplication.baseUrl}/api/v1/workspaces`, {
      headers: sessionHeaders(outsider),
    });
    const outsiderBody = (await outsiderList.json()) as Array<{ id: string }>;
    expect(outsiderBody).toEqual([]);
  });

  it('restricts API-key management to owner browser sessions', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const member = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Key management');
    const workspaceId = workspace.body['id'] as string;
    await addMember(testApplication.baseUrl, owner, workspaceId, member.user.email);

    const memberList = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      { headers: sessionHeaders(member) },
    );
    expect(memberList.status).toBe(403);

    const memberCreate = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(member),
        body: JSON.stringify({ name: 'member key', scopes: ['workflows:read'] }),
      },
    );
    expect(memberCreate.status).toBe(403);

    const created = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ name: 'owner key', scopes: ['workflows:read'] }),
      },
    );
    const createdBody = (await created.json()) as { secret: string };
    expect(created.status).toBe(201);

    const apiKeyList = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      { headers: apiKeyHeaders(createdBody.secret) },
    );
    expect(apiKeyList.status).toBe(403);

    const createdMeta = (await (
      await fetch(`${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`, {
        headers: sessionHeaders(owner),
      })
    ).json()) as Array<{ id: string }>;

    const memberRevoke = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys/${createdMeta[0]!.id}`,
      { method: 'DELETE', headers: sessionHeaders(member) },
    );
    expect(memberRevoke.status).toBe(403);
  });

  it('permanently revokes keys issued by a removed member', async () => {
    const { baseUrl } = testApplication;
    const owner = (await register(baseUrl)).session!;
    const issuer = (await register(baseUrl)).session!;
    const { body } = await createWorkspace(baseUrl, owner, 'Membership and key lifecycle');
    const workspaceId = body['id'] as string;
    const workspaceUrl = `${baseUrl}/api/v1/workspaces/${workspaceId}`;

    expect((await addMember(baseUrl, owner, workspaceId, issuer.user.email, 'owner')).status).toBe(
      201,
    );
    const created = await fetch(`${workspaceUrl}/api-keys`, {
      method: 'POST',
      headers: jsonHeaders(issuer),
      body: JSON.stringify({ name: 'Issuer key', scopes: ['workflows:read'] }),
    });
    expect(created.status).toBe(201);
    const { secret } = (await created.json()) as { secret: string };
    const readWorkflows = () =>
      fetch(`${workspaceUrl}/workflows`, { headers: apiKeyHeaders(secret) });
    expect((await readWorkflows()).status).toBe(200);

    const removed = await fetch(`${workspaceUrl}/members/${issuer.user.id}`, {
      method: 'DELETE',
      headers: sessionHeaders(owner),
    });
    expect(removed.status).toBe(204);
    expect((await readWorkflows()).status).toBe(401);
    expect((await addMember(baseUrl, owner, workspaceId, issuer.user.email)).status).toBe(201);
    expect((await readWorkflows()).status).toBe(401);
  });

  it('rechecks a session revoked while an owner mutation waits for the workspace lock', async () => {
    const { app, baseUrl } = testApplication;
    const owner = (await register(baseUrl)).session!;
    const { body } = await createWorkspace(baseUrl, owner, 'Queued owner mutation');
    const workspaceId = body['id'] as string;
    const { db } = app.get<DatabaseClient>(DATABASE_CLIENT);
    let response: Promise<Response> | undefined;

    try {
      await db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('workspaces')
          .select(sql<number>`pg_backend_pid()`.as('pid'))
          .where('id', '=', workspaceId)
          .forNoKeyUpdate()
          .executeTakeFirstOrThrow();
        response = fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`, {
          method: 'POST',
          headers: jsonHeaders(owner),
          body: JSON.stringify({ name: 'Queued key', scopes: ['workflows:read'] }),
          signal: AbortSignal.timeout(8_000),
        });
        void response.catch(() => undefined);

        let blocked = false;
        const deadline = performance.now() + 3_000;
        while (!blocked && performance.now() < deadline) {
          const result = await sql<{ blocked: boolean }>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE ${row.pid} = ANY(pg_blocking_pids(pid))
            ) AS blocked
          `.execute(db);
          blocked = result.rows[0]?.blocked ?? false;
          if (!blocked) await delay(10);
        }
        expect(blocked).toBe(true);
        const loggedOut = await fetch(`${baseUrl}/api/v1/auth/logout`, {
          method: 'POST',
          headers: sessionHeaders(owner),
          signal: AbortSignal.timeout(3_000),
        });
        expect(loggedOut.status).toBe(204);
      });
      expect((await response)?.status).toBe(401);
      await expect(
        db.selectFrom('api_keys').select('id').where('workspace_id', '=', workspaceId).execute(),
      ).resolves.toEqual([]);
    } finally {
      await response?.catch(() => undefined);
    }
  });
});
