import { describe, expect, it } from 'vitest';
import { validateEnv } from './env';

const environment = {
  DATABASE_URL: 'postgres://local:local@127.0.0.1:5432/caredesk', DATABASE_SSL_MODE: 'disable',
  REDIS_URL: 'redis://127.0.0.1:6379', GOOGLE_CLIENT_ID: 'synthetic-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'synthetic-client-secret', GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/auth/google/callback',
  JWT_SECRET: 'synthetic-session-secret-for-tests-only', TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('local-only startup configuration', () => {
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
  ])('rejects remote storage without printing its credentials', (patch) => {
    let message = '';
    try { validateEnv({ ...environment, ...patch }); } catch (error) { message = String(error); }
    expect(message).toContain('loopback storage');
    expect(message).not.toContain('do-not-print');
  });
});
