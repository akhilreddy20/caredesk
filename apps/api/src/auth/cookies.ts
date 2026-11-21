import type { CookieOptions, Response } from 'express';
import type { ConfigService } from '@nestjs/config';

export const SESSION_COOKIE = 'caredesk_session';
export const CSRF_COOKIE = 'caredesk_csrf';
export const FLOW_COOKIE = 'caredesk_oauth';
export function cookieOptions(config: ConfigService): CookieOptions {
  return { httpOnly: true, secure: config.get<boolean>('COOKIE_SECURE', false), sameSite: 'lax', path: '/' };
}
export function clearSessionCookies(response: Response, config: ConfigService): void {
  response.clearCookie(SESSION_COOKIE, cookieOptions(config));
  response.clearCookie(CSRF_COOKIE, { ...cookieOptions(config), httpOnly: false });
  response.clearCookie(FLOW_COOKIE, cookieOptions(config));
}
