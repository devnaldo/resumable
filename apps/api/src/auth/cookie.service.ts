import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply } from 'fastify';
import type { Environment } from '../config/environment.js';

export interface AuthCookieNames {
  session: string;
  csrf: string;
}

@Injectable()
export class CookieService {
  readonly names: AuthCookieNames;
  readonly secure: boolean;

  constructor(configService: ConfigService) {
    const nodeEnv = configService.get<Environment['NODE_ENV']>('NODE_ENV') ?? 'production';
    const configured = configService.get<Environment['COOKIE_SECURE']>('COOKIE_SECURE');
    this.secure = typeof configured === 'boolean' ? configured : nodeEnv === 'production';
    this.names = {
      session: this.secure ? '__Host-resumable_session' : 'resumable_session',
      csrf: this.secure ? '__Host-resumable_csrf' : 'resumable_csrf',
    };
  }

  setSession(reply: FastifyReply, sessionToken: string, csrfToken: string, expiresAt: Date): void {
    const base: CookieSerializeOptions = {
      path: '/',
      sameSite: 'lax',
      secure: this.secure,
      expires: expiresAt,
    };

    reply.setCookie(this.names.session, sessionToken, { ...base, httpOnly: true });
    reply.setCookie(this.names.csrf, csrfToken, { ...base, httpOnly: false });
  }

  clear(reply: FastifyReply): void {
    const expired = new Date(0);
    const base: CookieSerializeOptions = {
      path: '/',
      sameSite: 'lax',
      secure: this.secure,
      expires: expired,
    };

    reply.setCookie(this.names.session, '', { ...base, httpOnly: true });
    reply.setCookie(this.names.csrf, '', { ...base, httpOnly: false });
  }
}
