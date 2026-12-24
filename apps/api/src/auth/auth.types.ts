import type { FastifyRequest } from 'fastify';
import type { WorkspaceRole } from '@resumable/database';

export const API_KEY_SCOPES = [
  'workflows:read',
  'workflows:write',
  'runs:read',
  'runs:write',
  'runs:resolve',
  'approvals:read',
  'approvals:write',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface SessionPrincipal {
  type: 'session';
  user: PublicUser;
  sessionId: string;
  csrfTokenHash: string;
}

export interface ApiKeyPrincipal {
  type: 'apiKey';
  user: PublicUser;
  apiKeyId: string;
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  scopes: ApiKeyScope[];
}

export type AuthPrincipal = SessionPrincipal | ApiKeyPrincipal;

export interface WorkspaceContext {
  id: string;
  role: WorkspaceRole;
}

export interface AuthenticatedRequest extends FastifyRequest {
  auth?: AuthPrincipal;
  workspace?: WorkspaceContext;
}
