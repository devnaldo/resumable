import { SetMetadata } from '@nestjs/common';
import type { ApiKeyScope } from './auth.types.js';

export const REQUIRED_SCOPES_KEY = 'resumable:required-scopes';

export const RequireScopes = (...scopes: ApiKeyScope[]): MethodDecorator =>
  SetMetadata(REQUIRED_SCOPES_KEY, scopes);
