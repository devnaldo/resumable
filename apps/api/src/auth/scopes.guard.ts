import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ApiKeyScope, AuthenticatedRequest } from './auth.types.js';
import { REQUIRED_SCOPES_KEY } from './require-scopes.decorator.js';

@Injectable()
export class ScopesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required =
      this.reflector.getAllAndOverride<ApiKeyScope[]>(REQUIRED_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (required.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const principal = request.auth;

    if (!principal) {
      throw new UnauthorizedException('Authentication required.');
    }

    if (principal.type === 'session') {
      return true;
    }

    if (required.every((scope) => principal.scopes.includes(scope))) {
      return true;
    }

    throw new ForbiddenException('API key lacks the required scope.');
  }
}
