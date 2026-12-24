import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from './auth.types.js';
import { AuthService } from './auth.service.js';
import { CookieService } from './cookie.service.js';
import { safeEqualStrings, sha256Hex } from './token.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    private readonly cookies: CookieService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;

    if (authorization !== undefined) {
      const match = /^Bearer\s+(\S+)$/i.exec(authorization);
      if (!match?.[1]) {
        throw new UnauthorizedException('Invalid credentials.');
      }

      const principal = await this.authService.authenticateApiKey(match[1]);
      if (!principal) {
        throw new UnauthorizedException('Invalid credentials.');
      }

      request.auth = principal;
      return true;
    }

    const sessionToken = request.cookies?.[this.cookies.names.session];
    if (!sessionToken) {
      throw new UnauthorizedException('Authentication required.');
    }

    const principal = await this.authService.authenticateSession(sessionToken);
    if (!principal) {
      throw new UnauthorizedException('Authentication required.');
    }

    if (!SAFE_METHODS.has(request.method)) {
      this.assertCsrf(request, principal.csrfTokenHash);
    }

    request.auth = principal;
    return true;
  }

  private assertCsrf(request: AuthenticatedRequest, csrfTokenHash: string): void {
    const header = request.headers['x-csrf-token'];
    const cookie = request.cookies?.[this.cookies.names.csrf];

    if (
      typeof header !== 'string' ||
      typeof cookie !== 'string' ||
      !safeEqualStrings(header, cookie) ||
      !safeEqualStrings(sha256Hex(header), csrfTokenHash)
    ) {
      throw new ForbiddenException('Invalid CSRF token.');
    }
  }
}
