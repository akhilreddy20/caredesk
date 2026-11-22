import { describe, expect, it } from 'vitest';
import { validateEnv } from './env';

const environment = {
  DATABASE_URL: 'postgres://local:local@127.0.0.1:5432/caredesk', DATABASE_SSL_MODE: 'disable',
  REDIS_URL: 'redis://127.0.0.1:6379', GOOGLE_CLIENT_ID: 'synthetic-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'synthetic-client-secret', GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/auth/google/callback',
  JWT_SECRET: 'synthetic-session-secret-for-tests-only', TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('AI-free startup and approved storage configuration', () => {
  it('defaults to one rules implementation and exposes no model endpoint or key', () => {
    expect(validateEnv(environment)).toMatchObject({ EXTRACTION_MODE: 'rules', LOCAL_ONLY_MODE: true, CLASSIFICATION_CONFIDENCE_THRESHOLD: 0.7 });
    const config = validateEnv({ ...environment, EXTERNAL_AI_API_KEY: 'ignored', LOCAL_MODEL_URL: 'http://127.0.0.1:11434' });
    expect(config).not.toHaveProperty('EXTERNAL_AI_API_KEY');
    expect(config).not.toHaveProperty('LOCAL_MODEL_URL');
  });
  it.each(['local', 'hybrid'])('refuses obsolete %s model mode', (mode) => {
    expect(() => validateEnv({ ...environment, EXTRACTION_MODE: mode })).toThrow('EXTRACTION_MODE');
  });
  it('cannot disable local-only or lower the review classification floor', () => {
    expect(() => validateEnv({ ...environment, LOCAL_ONLY_MODE: 'false' })).toThrow('LOCAL_ONLY_MODE');
    expect(() => validateEnv({ ...environment, CLASSIFICATION_CONFIDENCE_THRESHOLD: 0.6 })).toThrow('CLASSIFICATION_CONFIDENCE_THRESHOLD');
  });
  it.each([
    { DATABASE_URL: 'postgres://user:do-not-print@remote.example.test:5432/database', DATABASE_SSL_MODE: 'verify-full' },
    { REDIS_URL: 'rediss://user:do-not-print@cache.example.test:6379' },
    { DATABASE_URL: 'postgres://user:do-not-print@localhost.example.test:5432/database' },
  ])('rejects unapproved storage without printing its credentials', (patch) => {
    let message = '';
    try { validateEnv({ ...environment, ...patch }); } catch (error) { message = String(error); }
    expect(message).toMatch(/loopback PostgreSQL|loopback Redis/);
    expect(message).not.toContain('do-not-print');
  });
  it.each([
    'postgresql://postgres:encoded%40password@db.abcdefghijklmnopqrst.supabase.co:5432/postgres',
    'postgresql://postgres.abcdefghijklmnopqrst:encoded%40password@aws-0-ap-south-1.pooler.supabase.com:5432/postgres',
    'postgresql://postgres.abcdefghijklmnopqrst:encoded%40password@aws-1-eu-west-2.pooler.supabase.com:5432/postgres',
    'postgresql://caredesk:encoded%40password@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com:5432/caredesk',
    'postgresql://caredesk:encoded%40password@caredesk-demo.cluster-abcdefghijkl.ap-south-1.rds.amazonaws.com:5432/caredesk',
  ])('permits configured hosted PostgreSQL with verified TLS: %s', (url) => {
    expect(validateEnv({ ...environment, DATABASE_URL: url, DATABASE_SSL_MODE: 'verify-full', REDIS_URL: 'redis://redis:6379' }))
      .toMatchObject({ DATABASE_URL: url, DATABASE_SSL_MODE: 'verify-full', LOCAL_ONLY_MODE: true, EXTRACTION_MODE: 'rules' });
  });
  it('accepts verified-TLS PostgreSQL and Redis in the private event Compose network', () => {
    const DATABASE_URL = 'postgresql://caredesk:synthetic-only@postgres:5432/caredesk';
    const REDIS_URL = 'rediss://:synthetic-only@redis:6379';
    expect(validateEnv({ ...environment, DATABASE_URL, REDIS_URL, DATABASE_SSL_MODE: 'verify-full' }))
      .toMatchObject({ DATABASE_URL, REDIS_URL, DATABASE_SSL_MODE: 'verify-full', LOCAL_ONLY_MODE: true });
  });
  it.each([
    { DATABASE_URL: 'postgres://user:do-not-print@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', DATABASE_SSL_MODE: 'disable' },
    { DATABASE_URL: 'postgres://user:do-not-print@db.abcdefghijklmnopqrst.supabase.co:443/postgres', DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: 'postgres://user:do-not-print@aws-0-ap-south-1.pooler.supabase.com:6543/postgres', DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: 'postgres://user:do-not-print@db.abcdefghijklmnopqrst.supabase.co.evil.test:5432/postgres', DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: 'postgres://user:do-not-print@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com:5432/caredesk', DATABASE_SSL_MODE: 'disable' },
    { DATABASE_URL: 'postgres://user:do-not-print@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com:443/caredesk', DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: 'postgres://user:do-not-print@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com.evil.test:5432/caredesk', DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: 'postgres://user:do-not-print@localhost:5432/postgres?host=api.openai.com' },
    { DATABASE_URL: 'postgres://user:do-not-print@localhost:5432/postgres?sslmode=no-verify' },
    { DATABASE_URL: 'postgres://user:do-not-print@localhost:5432/postgres#destination' },
    { DATABASE_URL: 'postgres://user:do-not-print@postgres:5432/caredesk', DATABASE_SSL_MODE: 'disable' },
    { DATABASE_URL: 'postgres://user:do-not-print@postgres:5433/caredesk', DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: 'postgres://user:do-not-print@postgres.external.test:5432/caredesk', DATABASE_SSL_MODE: 'verify-full' },
    { REDIS_URL: 'redis://user:do-not-print@redis:6379?host=external.test' },
    { REDIS_URL: 'redis://user:do-not-print@redis:6380' },
    { REDIS_URL: 'rediss://user:do-not-print@redis:6379?rejectUnauthorized=false' },
  ])('rejects TLS and destination bypasses without credentials in errors', (patch) => {
    expect(() => validateEnv({ ...environment, ...patch })).toThrow('Invalid configuration');
    try { validateEnv({ ...environment, ...patch }); } catch (error) { expect(String(error)).not.toContain('do-not-print'); }
  });
  it('retains IPv6 loopback support for private databases and queues', () => {
    expect(validateEnv({ ...environment, DATABASE_URL: 'postgres://local:local@[::1]:5433/caredesk', REDIS_URL: 'redis://[::1]:6380' }))
      .toMatchObject({ DATABASE_SSL_MODE: 'disable', LOCAL_ONLY_MODE: true });
  });
  it('accepts one HTTPS origin with secure cookies for the hosted application', () => {
    expect(validateEnv({ ...environment, NODE_ENV: 'production', COOKIE_SECURE: 'true',
      WEB_ORIGIN: 'https://care.example.test', API_ORIGIN: 'https://care.example.test',
      GOOGLE_REDIRECT_URI: 'https://care.example.test/api/auth/google/callback' }))
      .toMatchObject({ COOKIE_SECURE: true, WEB_ORIGIN: 'https://care.example.test', API_ORIGIN: 'https://care.example.test' });
  });
  it('rejects split production origins that the same-origin frontend cannot reach', () => {
    expect(() => validateEnv({ ...environment, NODE_ENV: 'production', COOKIE_SECURE: 'true',
      WEB_ORIGIN: 'https://web.example.test', API_ORIGIN: 'https://api.example.test',
      GOOGLE_REDIRECT_URI: 'https://api.example.test/api/auth/google/callback' })).toThrow('WEB_ORIGIN must equal API_ORIGIN');
  });
});
