import { randomUUID } from 'node:crypto';

export interface TestUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface TestSession {
  cookie: string;
  csrfToken: string;
  user: TestUser;
}

export interface AuthHttpResult {
  response: Response;
  body: Record<string, unknown>;
  session?: TestSession;
}

export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}-${randomUUID()}@example.com`;
}

export const TEST_PASSWORD = 'Resumable-Test-Password-123!';

function cookiePair(setCookies: string[], name: string): string | undefined {
  for (const cookie of setCookies) {
    const pair = cookie.split(';', 1)[0];
    if (pair?.startsWith(`${name}=`)) {
      return pair;
    }
  }
  return undefined;
}

function readSession(response: Response, body: Record<string, unknown>): TestSession {
  const setCookies = response.headers.getSetCookie();
  const session = cookiePair(setCookies, 'resumable_session');
  const csrf = cookiePair(setCookies, 'resumable_csrf');
  const csrfToken = body['csrfToken'];

  if (!session || !csrf || typeof csrfToken !== 'string' || !body['user']) {
    throw new Error('Authentication response did not include a complete session');
  }

  return {
    cookie: `${session}; ${csrf}`,
    csrfToken,
    user: body['user'] as TestUser,
  };
}

export async function register(
  baseUrl: string,
  overrides: { email?: string; password?: string; displayName?: string } = {},
): Promise<AuthHttpResult> {
  const response = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: overrides.email ?? uniqueEmail('register'),
      password: overrides.password ?? TEST_PASSWORD,
      displayName: overrides.displayName ?? 'Test User',
    }),
  });

  const body = (await response.json()) as Record<string, unknown>;
  return {
    response,
    body,
    ...(response.status === 201 ? { session: readSession(response, body) } : {}),
  };
}

export async function login(
  baseUrl: string,
  email: string,
  password: string,
): Promise<AuthHttpResult> {
  const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

  const body = (await response.json()) as Record<string, unknown>;
  return {
    response,
    body,
    ...(response.status === 200 ? { session: readSession(response, body) } : {}),
  };
}

export function sessionHeaders(session: TestSession, csrf = true): Record<string, string> {
  return {
    cookie: session.cookie,
    ...(csrf ? { 'x-csrf-token': session.csrfToken } : {}),
  };
}

export function jsonHeaders(session: TestSession, csrf = true): Record<string, string> {
  return { ...sessionHeaders(session, csrf), 'content-type': 'application/json' };
}

export async function createWorkspace(
  baseUrl: string,
  session: TestSession,
  name = 'Test Workspace',
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/api/v1/workspaces`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ name }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  return { response, body };
}

export function apiKeyHeaders(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
}
