import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { randomBytes, createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../src/common/crypto.service';
import { validateEnv } from '../src/common/env';
import { maskSensitiveText } from '../src/common/privacy';
import { AuthService, GOOGLE_SCOPES } from '../src/auth/auth.service';
import { AuthGuard } from '../src/auth/auth.guard';
import type { UsersService } from '../src/users/users.service';
import { upsertMemberSchema, formatIndianDate, formatINR } from '@caredesk/shared';

const values = {
  NODE_ENV: 'test', PORT: '3001', WEB_ORIGIN: 'http://localhost:5173', API_ORIGIN: 'http://localhost:3001',
  DATABASE_URL: 'postgresql://local:local@127.0.0.1:5432/caredesk', DATABASE_SSL_MODE: 'disable',
  REDIS_URL: 'redis://127.0.0.1:6379', GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-only-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/auth/google/callback', JWT_SECRET: randomBytes(48).toString('base64url'),
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'), COOKIE_SECURE: 'false', SESSION_TTL_SECONDS: '3600',
};
const config = new ConfigService(validateEnv(values));
const crypto = new CryptoService(config);
const jwt = new JwtService({ secret: values.JWT_SECRET, signOptions: { algorithm: 'HS256' } });
const account = { id: 'a5d0fbc1-34f8-4c34-91ea-ce7d56e6b7d4', email: 'test@example.com', language: 'en', createdAt: new Date().toISOString() };
const users = { getById: vi.fn(async () => account) } as unknown as UsersService;

describe('credential encryption', () => {
  it('uses fresh nonces, authenticates ciphertext, and binds the encrypted token to its Google owner', () => {
    const first = crypto.encrypt('sensitive-refresh-token', 'google-owner-a');
    const second = crypto.encrypt('sensitive-refresh-token', 'google-owner-a');
    expect(first).not.toBe(second);
    expect(first).not.toContain('sensitive-refresh-token');
    expect(crypto.decrypt(first, 'google-owner-a')).toBe('sensitive-refresh-token');
    expect(() => crypto.decrypt(first, 'google-owner-b')).toThrow();
    const segments = first.split('.');
    const bytes = Buffer.from(segments[3]!, 'base64url');
    bytes[0] = bytes[0]! ^ 1;
    segments[3] = bytes.toString('base64url');
    expect(() => crypto.decrypt(segments.join('.'), 'google-owner-a')).toThrow();
  });
});

describe('Google login and cookie session security', () => {
  it('requests only read-only document/email access with offline consent, state, nonce and S256 PKCE', async () => {
    const auth = new AuthService(config, jwt, users, crypto);
    const login = await auth.createLogin();
    const url = new URL(login.url);
    const flow = await jwt.verifyAsync<{ state: string; nonce: string; verifier: string }>(login.flowCookie, { issuer: 'caredesk', audience: 'caredesk-oauth' });
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(GOOGLE_SCOPES);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('state')).toBe(flow.state);
    expect(url.searchParams.get('nonce')).toBe(flow.nonce);
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(flow.verifier).digest('base64url'));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    await expect(auth.finishLogin('unused-code', 'wrong-state', login.flowCookie)).rejects.toThrow('oauth_state');
    await expect(auth.verifySession(login.flowCookie)).rejects.toThrow();
  });

  it('requires a valid cookie, authenticates the owner, and rejects missing CSRF and cross-origin writes', async () => {
    const auth = new AuthService(config, jwt, users, crypto);
    const session = await auth.createSession(account.id);
    const guard = new AuthGuard(new Reflector(), auth, users, config);
    function context(method: string, headers: Record<string, string>, token: string | undefined = session.token): ExecutionContext {
      const request = { method, cookies: { caredesk_session: token }, get: (name: string) => headers[name.toLowerCase()] };
      return { getHandler: () => () => undefined, getClass: () => class TestController {}, switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    }
    await expect(guard.canActivate(context('GET', {}))).resolves.toBe(true);
    await expect(guard.canActivate(context('POST', {}))).rejects.toThrow('could not be verified');
    await expect(guard.canActivate(context('POST', { 'x-csrf-token': session.csrf, origin: 'https://untrusted.example' }))).rejects.toThrow('origin');
    await expect(guard.canActivate(context('POST', { 'x-csrf-token': session.csrf, origin: values.WEB_ORIGIN }))).resolves.toBe(true);
    await expect(guard.canActivate(context('GET', {}, 'invalid-session'))).rejects.toThrow('session');
    expect(users.getById).toHaveBeenCalledWith(account.id);
  });

  it('rejects expired and wrong-audience JWTs', async () => {
    const auth = new AuthService(config, jwt, users, crypto);
    const claims = { sub: account.id, csrf: 'test', purpose: 'session' };
    const expired = await jwt.signAsync(claims, { expiresIn: -1, issuer: 'caredesk', audience: 'caredesk-web' });
    const otherAudience = await jwt.signAsync(claims, { expiresIn: 100, issuer: 'caredesk', audience: 'other-app' });
    await expect(auth.verifySession(expired)).rejects.toThrow('session');
    await expect(auth.verifySession(otherAudience)).rejects.toThrow('session');
  });
});

describe('privacy, input and Indian formatting', () => {
  it('configures processing without model keys and ignores obsolete provider settings', () => {
    const configured = validateEnv({ ...values, ANTHROPIC_API_KEY: 'obsolete-synthetic', VOYAGE_API_KEY: 'obsolete-synthetic' });
    expect(configured.EXTRACT_MAX_INPUT_CHARS).toBe(40000);
    expect(configured).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(configured).not.toHaveProperty('VOYAGE_API_KEY');
    expect(() => validateEnv({ ...values, EXTRACT_MAX_INPUT_CHARS: '0' })).toThrow('EXTRACT_MAX_INPUT_CHARS');
  });

  it('masks Aadhaar, PAN and contextual policy identifiers in filenames and subjects', () => {
    const masked = maskSensitiveText('Aadhaar_1234_5678_9012 PAN_ABCDE1234F policy no: LIC-123456789.pdf');
    expect(masked).not.toContain('1234_5678');
    expect(masked).not.toContain('ABCDE1234F');
    expect(masked).not.toContain('LIC-123456789');
    expect(masked).toContain('9012');
    expect(masked).toContain('234F');
    expect(masked).toContain('6789');
    expect(maskSensitiveText('Policy renewal due 21/11/2026')).toBe('Policy renewal due 21/11/2026');
  });

  it('accepts Hindi aliases and valid leap days, rejects impossible/future birthdays and extra owner fields', () => {
    const input = { name: 'Ramesh', relation: 'father', dateOfBirth: '1964-02-29', aliases: ['Ramesh K.', 'K Ramesh', 'रमेश'] };
    expect(upsertMemberSchema.parse(input).aliases).toContain('रमेश');
    expect(upsertMemberSchema.safeParse({ ...input, dateOfBirth: '1963-02-29' }).success).toBe(false);
    expect(upsertMemberSchema.safeParse({ ...input, dateOfBirth: '2999-01-01' }).success).toBe(false);
    expect(upsertMemberSchema.safeParse({ ...input, userId: 'another-account' }).success).toBe(false);
    expect(formatIndianDate('1964-02-29')).toBe('29/02/1964');
    expect(formatINR(125000)).toContain('1,25,000');
  });

  it('rejects unsafe database TLS settings and production cookie settings without disclosing secrets', () => {
    expect(() => validateEnv({ ...values, DATABASE_URL: 'not-a-database-url' })).toThrow('DATABASE_URL');
    expect(() => validateEnv({ ...values, WEB_ORIGIN: 'not-an-origin' })).toThrow('WEB_ORIGIN');
    expect(() => validateEnv({ ...values, DATABASE_URL: 'postgresql://person:secret-password@db.example.com:5432/postgres' })).toThrow('loopback');
    expect(() => validateEnv({ ...values, DATABASE_URL: `${values.DATABASE_URL}?sslmode=no-verify` })).toThrow('SSL');
    expect(() => validateEnv({ ...values, NODE_ENV: 'production' })).toThrow('secure cookies');
    expect(() => validateEnv({ ...values, TOKEN_ENCRYPTION_KEY: 'super-secret-but-invalid' })).toThrow('32-byte');
    try { validateEnv({ ...values, TOKEN_ENCRYPTION_KEY: 'super-secret-but-invalid' }); }
    catch (error) { expect(String(error)).not.toContain('super-secret-but-invalid'); }
  });

  it('normalizes origin trailing slashes so browser Origin and CORS checks stay consistent', () => {
    const normalized = validateEnv({ ...values, WEB_ORIGIN: 'http://localhost:5173/', API_ORIGIN: 'http://localhost:3001/' });
    expect(normalized.WEB_ORIGIN).toBe('http://localhost:5173');
    expect(normalized.API_ORIGIN).toBe('http://localhost:3001');
    expect(() => validateEnv({ ...values, WEB_ORIGIN: 'http://:password@localhost:5173' })).toThrow('origin');
  });
});
