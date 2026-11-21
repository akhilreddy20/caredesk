import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { User } from '@caredesk/shared';
import { UsersService } from '../users/users.service';
import { CryptoService } from '../common/crypto.service';

export const GOOGLE_SCOPES = [
  'openid', 'email', 'profile',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/gmail.readonly',
];
interface OAuthFlow { state: string; nonce: string; verifier: string; purpose: 'oauth'; }
export interface SessionClaims { sub: string; csrf: string; purpose: 'session'; }
export function constantTimeEquals(first: string, second: string): boolean {
  const a = Buffer.from(first);
  const b = Buffer.from(second);
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    private readonly crypto: CryptoService,
  ) {}

  private client(): OAuth2Client {
    return new OAuth2Client({
      clientId: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
      clientSecret: this.config.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
      redirectUri: this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
    });
  }

  async createLogin(): Promise<{ url: string; flowCookie: string }> {
    const flow: OAuthFlow = {
      state: randomBytes(32).toString('base64url'),
      nonce: randomBytes(32).toString('base64url'),
      verifier: randomBytes(48).toString('base64url'),
      purpose: 'oauth',
    };
    const challenge = createHash('sha256').update(flow.verifier).digest('base64url');
    const url = new URL(this.client().generateAuthUrl({
      scope: GOOGLE_SCOPES,
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: false,
      state: flow.state,
      code_challenge: challenge,
      code_challenge_method: CodeChallengeMethod.S256,
    }));
    url.searchParams.set('nonce', flow.nonce);
    const flowCookie = await this.jwt.signAsync(flow, { expiresIn: 600, audience: 'caredesk-oauth', issuer: 'caredesk' });
    return { url: url.toString(), flowCookie };
  }

  async finishLogin(code: string, state: string, flowCookie: string): Promise<User> {
    let flow: OAuthFlow;
    try {
      flow = await this.jwt.verifyAsync<OAuthFlow>(flowCookie, { audience: 'caredesk-oauth', issuer: 'caredesk', algorithms: ['HS256'] });
    } catch { throw new UnauthorizedException('oauth_state'); }
    if (flow.purpose !== 'oauth' || typeof flow.state !== 'string' || !constantTimeEquals(flow.state, state)) {
      throw new UnauthorizedException('oauth_state');
    }
    const client = this.client();
    const { tokens } = await client.getToken({ code, codeVerifier: flow.verifier, redirect_uri: this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI') });
    if (!tokens.id_token || !tokens.access_token) throw new UnauthorizedException('google_identity');
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID') });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email || !payload.email_verified || payload.nonce !== flow.nonce) {
      throw new UnauthorizedException('google_identity');
    }
    const scopes = tokens.scope?.split(' ') ?? (await client.getTokenInfo(tokens.access_token)).scopes;
    if (!GOOGLE_SCOPES.slice(3).every((scope) => scopes.includes(scope))) throw new UnauthorizedException('missing_scopes');
    return this.users.saveGoogleUser(payload.sub, payload.email, tokens.refresh_token ?? undefined);
  }

  async createSession(userId: string): Promise<{ token: string; csrf: string }> {
    const csrf = randomBytes(32).toString('base64url');
    const token = await this.jwt.signAsync({ sub: userId, csrf, purpose: 'session' }, {
      expiresIn: this.config.getOrThrow<number>('SESSION_TTL_SECONDS'), audience: 'caredesk-web', issuer: 'caredesk',
    });
    return { token, csrf };
  }

  async verifySession(token: string): Promise<SessionClaims> {
    try {
      const payload = await this.jwt.verifyAsync<SessionClaims>(token, { audience: 'caredesk-web', issuer: 'caredesk', algorithms: ['HS256'] });
      if (payload.purpose !== 'session' || !payload.sub || !payload.csrf) throw new Error('Invalid session');
      return payload;
    } catch { throw new UnauthorizedException('Your session has ended. Please sign in again.'); }
  }

  async getGoogleClient(userId: string): Promise<OAuth2Client> {
    const account = await this.users.getCredentials(userId);
    const client = this.client();
    let refreshToken: string;
    try { refreshToken = this.crypto.decrypt(account.refresh_token_encrypted, account.google_id); }
    catch { throw new UnauthorizedException('Google access needs to be reconnected. Please sign in again.'); }
    client.setCredentials({ refresh_token: refreshToken });
    client.on('tokens', (tokens) => {
      if (tokens.refresh_token) {
        void this.users.saveRefreshToken(userId, account.google_id, tokens.refresh_token)
          .catch(() => this.logger.warn('Could not update a rotated Google credential. Reconnect if access expires.'));
      }
    });
    return client;
  }
}
