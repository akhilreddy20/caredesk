import { Controller, Get, HttpCode, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { Public } from '../common/public.decorator';
import { AuthService } from './auth.service';
import { clearSessionCookies, cookieOptions, CSRF_COOKIE, FLOW_COOKIE, SESSION_COOKIE } from './cookies';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly config: ConfigService) {}

  @Public()
  @Get('google')
  async google(@Res() response: Response) {
    const login = await this.auth.createLogin();
    response.cookie(FLOW_COOKIE, login.flowCookie, { ...cookieOptions(this.config), maxAge: 600000 });
    response.redirect(login.url);
  }

  @Public()
  @Get('google/callback')
  async callback(@Query() query: Record<string, unknown>, @Req() request: Request, @Res() response: Response) {
    const webOrigin = this.config.getOrThrow<string>('WEB_ORIGIN');
    response.clearCookie(FLOW_COOKIE, cookieOptions(this.config));
    if (query['error']) { response.redirect(`${webOrigin}/?error=access_denied`); return; }
    const flowCookie: unknown = request.cookies?.[FLOW_COOKIE];
    if (typeof query['code'] !== 'string' || typeof query['state'] !== 'string' || typeof flowCookie !== 'string') {
      response.redirect(`${webOrigin}/?error=oauth_state`); return;
    }
    try {
      const user = await this.auth.finishLogin(query['code'], query['state'], flowCookie);
      const session = await this.auth.createSession(user.id);
      const maxAge = this.config.getOrThrow<number>('SESSION_TTL_SECONDS') * 1000;
      response.cookie(SESSION_COOKIE, session.token, { ...cookieOptions(this.config), maxAge });
      response.cookie(CSRF_COOKIE, session.csrf, { ...cookieOptions(this.config), httpOnly: false, maxAge });
      response.redirect(`${webOrigin}/onboarding`);
    } catch (error) {
      const known = error instanceof UnauthorizedException && ['oauth_state', 'google_identity', 'missing_scopes'].includes(error.message);
      response.redirect(`${webOrigin}/?error=${known ? error.message : 'google_connection_failed'}`);
    }
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) response: Response) { clearSessionCookies(response, this.config); }
}
