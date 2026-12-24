import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { AuthService } from './auth.service.js';
import { CookieService } from './cookie.service.js';
import { PasswordService } from './password.service.js';
import { ScopesGuard } from './scopes.guard.js';
import { SessionOnlyGuard } from './session-only.guard.js';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthGuard,
    AuthRateLimiter,
    CookieService,
    PasswordService,
    ScopesGuard,
    SessionOnlyGuard,
  ],
  exports: [AuthService, AuthGuard, AuthRateLimiter, CookieService, ScopesGuard, SessionOnlyGuard],
})
export class AuthModule {}
