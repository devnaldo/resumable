import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient } from '@resumable/database';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';
import {
  TEST_PASSWORD,
  apiKeyHeaders,
  createWorkspace,
  jsonHeaders,
  login,
  register,
  sessionHeaders,
  uniqueEmail,
} from './helpers/auth-client.js';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';

describe('authentication and sessions', () => {
  let testApplication: TestApplication;
  let logs = '';
  const stream = new PassThrough();

  beforeAll(async () => {
    stream.on('data', (chunk) => {
      logs += chunk.toString('utf8');
    });
    testApplication = await startTestApplication(undefined, {
      loggerStream: stream,
      loggerLevel: 'info',
    });
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('safely rejects nonrepresentable text before database writes', async () => {
    const { baseUrl } = testApplication;
    const invalid = await register(baseUrl, { displayName: 'Display\0name' });
    expect(invalid.response.status).toBe(400);

    const session = (await register(baseUrl)).session!;
    const invalidWorkspace = await createWorkspace(baseUrl, session, 'Workspace\ud800');
    expect(invalidWorkspace.response.status).toBe(400);

    const workspace = await createWorkspace(baseUrl, session, 'Representable workspace');
    const response = await fetch(`${baseUrl}/api/v1/workspaces/${workspace.body['id']}/api-keys`, {
      method: 'POST',
      headers: jsonHeaders(session),
      body: JSON.stringify({ name: 'Key\0name', scopes: ['workflows:read'] }),
    });
    expect(response.status).toBe(400);
  });

  it('registers a user, sets safe cookies, and serves the current user', async () => {
    const email = uniqueEmail('register-ok');
    const result = await register(testApplication.baseUrl, {
      email,
      displayName: 'Ada Lovelace',
    });

    expect(result.response.status).toBe(201);
    expect(result.session?.user.email).toBe(email);

    const setCookies = result.response.headers.getSetCookie();
    const sessionCookie = setCookies.find((cookie) => cookie.startsWith('resumable_session='));
    const csrfCookie = setCookies.find((cookie) => cookie.startsWith('resumable_csrf='));

    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Lax');
    expect(sessionCookie).toContain('Path=/');
    expect(csrfCookie).not.toContain('HttpOnly');
    expect(JSON.stringify(result.body)).not.toContain('password');
    expect(JSON.stringify(result.body)).not.toContain('hash');

    const me = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: sessionHeaders(result.session!),
    });
    const meBody = (await me.json()) as {
      authType: string;
      user: { email: string };
      workspaces: unknown[];
    };

    expect(me.status).toBe(200);
    expect(meBody.authType).toBe('session');
    expect(meBody.user.email).toBe(email);
    expect(meBody.workspaces).toEqual([]);
  });

  it('rejects duplicate registration under a concurrent race', async () => {
    const email = uniqueEmail('race');
    const [first, second] = await Promise.all([
      register(testApplication.baseUrl, { email }),
      register(testApplication.baseUrl, { email }),
    ]);

    expect([first.response.status, second.response.status].sort()).toEqual([201, 409]);
    const failed = first.response.status === 409 ? first : second;
    expect(JSON.stringify(failed.body)).not.toContain(TEST_PASSWORD);

    const loggedIn = await login(testApplication.baseUrl, email, TEST_PASSWORD);
    expect(loggedIn.response.status).toBe(200);
  });

  it('verifies passwords and rejects invalid credentials without enumeration', async () => {
    const email = uniqueEmail('password');
    await register(testApplication.baseUrl, { email });

    const wrong = await login(testApplication.baseUrl, email, 'Wrong-Password-123!');
    expect(wrong.response.status).toBe(401);
    expect(wrong.body['message']).toBe('Invalid email or password.');

    const unknown = await login(testApplication.baseUrl, uniqueEmail('unknown'), TEST_PASSWORD);
    expect(unknown.response.status).toBe(401);
    expect(unknown.body['message']).toBe('Invalid email or password.');

    const correct = await login(testApplication.baseUrl, email, TEST_PASSWORD);
    expect(correct.response.status).toBe(200);
  });

  it('rejects expired sessions', async () => {
    const result = await register(testApplication.baseUrl, { email: uniqueEmail('expired') });
    const database = testApplication.app.get<DatabaseClient>(DATABASE_CLIENT);

    await database.db
      .updateTable('auth_sessions')
      .set({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .where('user_id', '=', result.session!.user.id)
      .execute();

    const me = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: sessionHeaders(result.session!),
    });

    expect(me.status).toBe(401);
  });

  it('requires CSRF for cookie-authenticated mutations and revokes on logout', async () => {
    const result = await register(testApplication.baseUrl, { email: uniqueEmail('csrf') });

    const withoutCsrf = await fetch(`${testApplication.baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: { ...sessionHeaders(result.session!, false), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'CSRF blocked' }),
    });
    expect(withoutCsrf.status).toBe(403);

    const created = await createWorkspace(testApplication.baseUrl, result.session!, 'CSRF allowed');
    expect(created.response.status).toBe(201);

    const logoutWithoutCsrf = await fetch(`${testApplication.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: sessionHeaders(result.session!, false),
    });
    expect(logoutWithoutCsrf.status).toBe(403);

    const logout = await fetch(`${testApplication.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: sessionHeaders(result.session!),
    });
    expect(logout.status).toBe(204);
    expect(logout.headers.getSetCookie().join(';')).toContain('resumable_session=;');

    const me = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: sessionHeaders(result.session!),
    });
    expect(me.status).toBe(401);
  });

  it('rate limits repeated failed logins', async () => {
    const email = uniqueEmail('ratelimit');
    let lastStatus = 0;

    for (let attempt = 0; attempt < 11; attempt += 1) {
      const result = await login(testApplication.baseUrl, email, 'Wrong-Password-123!');
      lastStatus = result.response.status;
    }

    expect(lastStatus).toBe(429);
  });

  it('rate limits password spraying across rotating emails from one IP', async () => {
    let lastStatus = 0;

    for (let attempt = 0; attempt < 35; attempt += 1) {
      const result = await login(
        testApplication.baseUrl,
        uniqueEmail(`spray-${attempt}`),
        'Wrong-Password-123!',
      );
      lastStatus = result.response.status;
    }

    expect(lastStatus).toBe(429);
  });

  it('rejects a CSRF token from a different session', async () => {
    const first = (await register(testApplication.baseUrl, { email: uniqueEmail('csrf-a') }))
      .session!;
    const second = (await register(testApplication.baseUrl, { email: uniqueEmail('csrf-b') }))
      .session!;

    const pair = (cookie: string, name: string): string => {
      const value = cookie.split('; ').find((part) => part.startsWith(`${name}=`));
      if (!value) {
        throw new Error(`Missing ${name} cookie`);
      }
      return value;
    };

    const mixedCookie = [
      pair(first.cookie, 'resumable_session'),
      pair(second.cookie, 'resumable_csrf'),
    ].join('; ');

    const response = await fetch(`${testApplication.baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: {
        cookie: mixedCookie,
        'x-csrf-token': second.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Cross-session CSRF' }),
    });

    expect(response.status).toBe(403);
  });

  it('creates, lists, authenticates, and revokes scoped API keys', async () => {
    const result = await register(testApplication.baseUrl, { email: uniqueEmail('apikey') });
    const session = result.session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'API key workspace');
    const workspaceId = workspace.body['id'] as string;

    const created = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(session),
        body: JSON.stringify({ name: 'CI key', scopes: ['workflows:read'] }),
      },
    );
    const createdBody = (await created.json()) as {
      secret: string;
      apiKey: { id: string; prefix: string; scopes: string[] };
    };

    expect(created.status).toBe(201);
    expect(createdBody.secret).toMatch(/^df_[^.]+\..+$/);
    expect(createdBody.apiKey.scopes).toEqual(['workflows:read']);

    const listed = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      { headers: sessionHeaders(session) },
    );
    const listedBody = (await listed.json()) as Array<Record<string, unknown>>;

    expect(listed.status).toBe(200);
    expect(listedBody).toHaveLength(1);
    expect(JSON.stringify(listedBody)).not.toContain(createdBody.secret);
    expect(JSON.stringify(listedBody)).not.toContain('key_hash');

    const me = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: apiKeyHeaders(createdBody.secret),
    });
    const meBody = (await me.json()) as {
      authType: string;
      apiKey: { id: string };
      workspaces: Array<{ id: string }>;
    };
    expect(me.status).toBe(200);
    expect(meBody.authType).toBe('apiKey');
    expect(meBody.apiKey.id).toBe(createdBody.apiKey.id);
    expect(meBody.workspaces).toEqual([
      { id: workspaceId, name: 'API key workspace', role: 'owner' },
    ]);

    const mixedCredentials = {
      ...sessionHeaders(session, false),
      authorization: `Bearer ${createdBody.secret}`,
    };
    const mixedMe = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: mixedCredentials,
    });
    expect(mixedMe.status).toBe(200);
    expect(await mixedMe.json()).toMatchObject({ authType: 'apiKey' });

    const mixedLogout = await fetch(`${testApplication.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: mixedCredentials,
    });
    expect(mixedLogout.status).toBe(204);
    expect(mixedLogout.headers.getSetCookie()).toEqual([]);

    const invalidBearer = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: { ...sessionHeaders(session), authorization: 'Bearer invalid' },
    });
    expect(invalidBearer.status).toBe(401);

    const revoked = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys/${createdBody.apiKey.id}`,
      { method: 'DELETE', headers: sessionHeaders(session) },
    );
    expect(revoked.status).toBe(204);

    const afterRevoke = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: apiKeyHeaders(createdBody.secret),
    });
    expect(afterRevoke.status).toBe(401);
  });

  it('rejects missing and malformed credentials', async () => {
    const missing = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`);
    expect(missing.status).toBe(401);

    const malformed = await fetch(`${testApplication.baseUrl}/api/v1/auth/me`, {
      headers: { authorization: 'Bearer not-a-resumable-key' },
    });
    expect(malformed.status).toBe(401);
  });

  it('does not leak credentials into captured logs', () => {
    expect(logs).not.toContain(TEST_PASSWORD);
    expect(logs).not.toContain('df_');
    expect(logs).not.toContain('Wrong-Password-123!');
    expect(logs).not.toContain('resumable_session=');
  });
});
