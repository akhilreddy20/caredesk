import { ConfigService } from '@nestjs/config';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from './database.service';

const pool = vi.hoisted(() => ({ construct: vi.fn(), on: vi.fn() }));
vi.mock('pg', () => ({ Pool: class {
  constructor(options: unknown) { pool.construct(options); }
  on = pool.on;
} }));

const hosted = 'postgresql://postgres:synthetic-only@db.abcdefghijklmnopqrst.supabase.co:5432/postgres';
const rds = 'postgresql://caredesk:synthetic-only@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com:5432/caredesk';

describe('configured database TLS', () => {
  beforeEach(() => vi.clearAllMocks());
  it('constructs the hosted pool with mandatory certificate verification', () => {
    new DatabaseService(new ConfigService({ DATABASE_URL: hosted, DATABASE_SSL_MODE: 'verify-full' }));
    expect(pool.construct).toHaveBeenCalledWith(expect.objectContaining({ connectionString: hosted, ssl: { rejectUnauthorized: true } }));
  });
  it('defaults direct construction to certificate verification as well', () => {
    new DatabaseService(new ConfigService({ DATABASE_URL: hosted }));
    expect(pool.construct).toHaveBeenCalledWith(expect.objectContaining({ ssl: { rejectUnauthorized: true } }));
  });
  it('passes the configured RDS CA bundle and mandatory verification to PostgreSQL', () => {
    const directory = mkdtempSync(join(tmpdir(), 'caredesk-rds-ca-test-'));
    const caPath = join(directory, 'synthetic-ca.txt');
    const ca = 'Synthetic CA content for pool-configuration test; not a certificate.';
    try {
      writeFileSync(caPath, ca, { mode: 0o600 });
      new DatabaseService(new ConfigService({ DATABASE_URL: rds, DATABASE_SSL_CA: caPath }));
      expect(pool.construct).toHaveBeenCalledWith(expect.objectContaining({
        connectionString: rds, ssl: { rejectUnauthorized: true, ca },
      }));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it.each([
    { DATABASE_URL: hosted, DATABASE_SSL_MODE: 'disable' },
    { DATABASE_URL: hosted, DATABASE_SSL_MODE: 'no-verify' },
    { DATABASE_URL: `${hosted}?sslmode=no-verify`, DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: `${hosted}?host=external.test`, DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: rds, DATABASE_SSL_MODE: 'disable' },
    { DATABASE_URL: rds, DATABASE_SSL_MODE: 'no-verify' },
    { DATABASE_URL: `${rds}?sslmode=no-verify`, DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: `${rds}?host=external.test`, DATABASE_SSL_MODE: 'verify-full' },
  ])('rejects unsafe direct construction before a pool can connect', (configuration) => {
    expect(() => new DatabaseService(new ConfigService(configuration))).toThrow();
    expect(pool.construct).not.toHaveBeenCalled();
  });
  it('retains explicit non-TLS loopback PostgreSQL for local development', () => {
    new DatabaseService(new ConfigService({ DATABASE_URL: 'postgres://local:local@[::1]:5433/caredesk', DATABASE_SSL_MODE: 'disable' }));
    expect(pool.construct).toHaveBeenCalledWith(expect.objectContaining({ ssl: false }));
  });
});
