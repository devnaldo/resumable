import type { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { createApplication } from '../src/bootstrap.js';
import { environmentSchema } from '../src/config/environment.js';
import { CookieService } from '../src/auth/cookie.service.js';
import { authorizeWorkspaceScope } from '../src/auth/workspace-authorization.js';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';
import type { DatabaseClient } from '@resumable/database';
import { createWorkspace, jsonHeaders, register } from './helpers/auth-client.js';
import { AuthService } from '../src/auth/auth.service.js';
import { canonicalJson } from '../src/workflows/canonical-json.js';
import { startTestApplication } from './helpers/start-test-application.js';

describe('browser security configuration', () => {
  it('preserves own keys during canonical hashing without changing the object prototype', () => {
    expect(canonicalJson(JSON.parse('{"z":1,"__proto__":{"nested":true}}'))).toBe(
      '{"__proto__":{"nested":true},"z":1}',
    );
  });

  it('requires the current owner role at the operator write boundary', async () => {
    const { app, baseUrl } = await startTestApplication();
    try {
      const owner = (await register(baseUrl)).session!;
      const { body } = await createWorkspace(baseUrl, owner, 'Operator role boundary');
      const workspaceId = body['id'] as string;
      const token = /^resumable_session=([^;]+)/.exec(owner.cookie)?.[1];
      const principal = await app.get(AuthService).authenticateSession(token!);
      expect(principal).toBeDefined();

      const successor = (await register(baseUrl)).session!;
      const members = `${baseUrl}/api/v1/workspaces/${workspaceId}/members`;
      const added = await fetch(members, {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ email: successor.user.email, role: 'owner' }),
      });
      expect(added.status).toBe(201);
      const demoted = await fetch(`${members}/${owner.user.id}`, {
        method: 'PATCH',
        headers: jsonHeaders(successor),
        body: JSON.stringify({ role: 'member' }),
      });
      expect(demoted.status).toBe(200);

      const database = app.get<DatabaseClient>(DATABASE_CLIENT);
      await expect(
        database.db
          .transaction()
          .execute((trx) =>
            authorizeWorkspaceScope(trx, workspaceId, principal!, 'runs:resolve', 'owner'),
          ),
      ).rejects.toThrow('Workspace role does not permit this operation.');
    } finally {
      await app.close();
    }
  });

  it('applies an explicit restrictive CORS allowlist with credentials', async () => {
    const testApplication = await startTestApplication(undefined, {
      corsOrigins: ['https://app.example.com'],
    });

    try {
      const allowed = await fetch(`${testApplication.baseUrl}/api/v1/health/live`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://app.example.com',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'content-type, x-csrf-token',
        },
      });

      expect(allowed.status).toBe(204);
      expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
      expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

      const denied = await fetch(`${testApplication.baseUrl}/api/v1/health/live`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://evil.example.com',
          'access-control-request-method': 'GET',
        },
      });

      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await testApplication.app.close();
    }
  });

  it('rejects wildcard or path-bearing CORS origins in configuration', () => {
    const corsSchema = environmentSchema.shape.CORS_ORIGINS;
    expect(corsSchema.safeParse('*').success).toBe(false);
    expect(corsSchema.safeParse('https://app.example.com/path').success).toBe(false);
    expect(corsSchema.safeParse('https://app.example.com,https://two.example.com').success).toBe(
      true,
    );
  });

  it('allows an explicit insecure-cookie override for loopback self-hosting', () => {
    const cookies = new CookieService({
      get: (key: string) =>
        key === 'NODE_ENV' ? 'production' : key === 'COOKIE_SECURE' ? false : undefined,
    } as unknown as ConfigService);
    const reply = { setCookie: vi.fn() } as unknown as FastifyReply;
    cookies.setSession(reply, 'session-secret', 'csrf-secret', new Date(Date.now() + 60_000));
    const calls = vi.mocked(reply.setCookie).mock.calls;
    expect(calls[0]?.[0]).toBe('resumable_session');
    expect(calls[0]?.[2]).toEqual(expect.objectContaining({ secure: false }));
    expect(calls[1]?.[0]).toBe('resumable_csrf');
    expect(calls[1]?.[2]).toEqual(expect.objectContaining({ secure: false }));
  });

  it('builds secure __Host- cookies in production', () => {
    const cookies = new CookieService({
      get: () => 'production',
    } as unknown as ConfigService);
    const reply = { setCookie: vi.fn() } as unknown as FastifyReply;
    const expiresAt = new Date(Date.now() + 60_000);

    cookies.setSession(reply, 'session-secret', 'csrf-secret', expiresAt);

    const calls = vi.mocked(reply.setCookie).mock.calls;
    expect(calls).toHaveLength(2);

    const [sessionName, sessionValue, sessionOptions] = calls[0]!;
    expect(sessionName).toBe('__Host-resumable_session');
    expect(sessionValue).toBe('session-secret');
    expect(sessionOptions).toEqual(
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        expires: expiresAt,
      }),
    );

    const [csrfName, csrfValue, csrfOptions] = calls[1]!;
    expect(csrfName).toBe('__Host-resumable_csrf');
    expect(csrfValue).toBe('csrf-secret');
    expect(csrfOptions).toEqual(
      expect.objectContaining({
        httpOnly: false,
        secure: true,
        sameSite: 'lax',
        path: '/',
      }),
    );
  });

  it('uses non-secure test cookies without the __Host- prefix', () => {
    const cookies = new CookieService({ get: () => 'test' } as unknown as ConfigService);
    const reply = { setCookie: vi.fn() } as unknown as FastifyReply;

    cookies.setSession(reply, 'session', 'csrf', new Date(Date.now() + 60_000));

    const calls = vi.mocked(reply.setCookie).mock.calls;
    expect(calls[0]?.[0]).toBe('resumable_session');
    expect(calls[0]?.[2]).toEqual(expect.objectContaining({ secure: false }));
    expect(calls[1]?.[0]).toBe('resumable_csrf');
  });

  it('rejects an invalid programmatic CORS origin through the real app path', async () => {
    await expect(createApplication(undefined, { corsOrigins: ['not-a-url'] })).rejects.toThrow();
  });
});
