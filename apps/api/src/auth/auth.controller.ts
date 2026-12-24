import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { parseOrThrow } from '../common/validation/zod.js';
import { loginSchema, registerSchema } from './auth.schemas.js';
import { AuthGuard } from './auth.guard.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedRequest, PublicUser, WorkspaceSummary } from './auth.types.js';
import { CookieService } from './cookie.service.js';
import { sha256Hex } from './token.js';

interface AuthResponse {
  user: PublicUser;
  csrfToken: string;
  expiresAt: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly cookies: CookieService,
    private readonly rateLimiter: AuthRateLimiter,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Header('cache-control', 'no-store')
  async register(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthResponse> {
    const input = parseOrThrow(registerSchema, body);
    const key = `register:${request.ip}`;
    // Successful registrations still consume the IP bucket: the limiter is a
    // guard against account-creation floods, not only duplicate attempts.
    this.rateLimiter.consume(key, this.rateLimiter.registrationMax);

    const result = await this.authService.register(input);
    this.cookies.setSession(
      reply,
      result.session.token,
      result.session.csrfToken,
      result.session.expiresAt,
    );

    return {
      user: result.user,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt.toISOString(),
    };
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async login(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthResponse> {
    const input = parseOrThrow(loginSchema, body);
    // A per-IP bucket prevents password spraying across many accounts; the
    // per-account bucket limits repeated guesses against one account.
    this.rateLimiter.consume(`login-ip:${request.ip}`, this.rateLimiter.loginIpMax);
    const key = `login:${request.ip}:${sha256Hex(input.email)}`;
    this.rateLimiter.consume(key);

    const result = await this.authService.login(input);
    this.rateLimiter.reset(key);
    this.cookies.setSession(
      reply,
      result.session.token,
      result.session.csrfToken,
      result.session.expiresAt,
    );

    return {
      user: result.user,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt.toISOString(),
    };
  }

  @Post('logout')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('cache-control', 'no-store')
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    if (request.auth?.type === 'session') {
      await this.authService.revokeSession(request.auth.sessionId);
      this.cookies.clear(reply);
    }
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @Header('cache-control', 'no-store')
  async me(@Req() request: AuthenticatedRequest): Promise<{
    authType: 'session' | 'apiKey';
    user: PublicUser;
    workspaces: WorkspaceSummary[];
    apiKey?: { id: string; workspaceId: string; scopes: string[] };
  }> {
    const principal = request.auth;
    if (!principal) {
      throw new Error('AuthGuard did not attach a principal');
    }

    const current = await this.authService.getCurrentUser(
      principal.user.id,
      principal.type === 'apiKey' ? principal.workspaceId : undefined,
    );

    if (principal.type === 'session') {
      return { authType: 'session', ...current };
    }

    return {
      authType: 'apiKey',
      ...current,
      apiKey: {
        id: principal.apiKeyId,
        workspaceId: principal.workspaceId,
        scopes: principal.scopes,
      },
    };
  }
}
