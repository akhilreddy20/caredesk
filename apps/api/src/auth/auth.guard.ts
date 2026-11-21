import { ForbiddenException, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AuthService, constantTimeEquals } from './auth.service';
import { UsersService } from '../users/users.service';
import { IS_PUBLIC } from '../common/public.decorator';
import type { AuthenticatedRequest } from '../common/types';
import { SESSION_COOKIE } from './cookies';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService, private readonly users: UsersService, private readonly config: ConfigService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookie: unknown = request.cookies?.[SESSION_COOKIE];
    if (typeof cookie !== 'string') throw new UnauthorizedException('Please sign in with Google.');
    const session = await this.auth.verifySession(cookie);
    const user = await this.users.getById(session.sub);
    request.user = { id: user.id, email: user.email, language: user.language, csrf: session.csrf };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const origin = request.get('origin');
      if (origin && origin !== this.config.getOrThrow<string>('WEB_ORIGIN')) throw new ForbiddenException('Request origin is not allowed.');
      const csrf = request.get('X-CSRF-Token');
      if (!csrf || !constantTimeEquals(csrf, session.csrf)) throw new ForbiddenException('Your request could not be verified. Refresh the page and try again.');
    }
    return true;
  }
}
