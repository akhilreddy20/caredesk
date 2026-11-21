import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from './database.service';

const pool = vi.hoisted(() => ({ construct: vi.fn(), on: vi.fn() }));
vi.mock('pg', () => ({ Pool: class {
  constructor(options: unknown) { pool.construct(options); }
  on = pool.on;
} }));

const hosted = 'postgresql://postgres:synthetic-only@db.abcdefghijklmnopqrst.supabase.co:5432/postgres';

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
  it.each([
    { DATABASE_URL: hosted, DATABASE_SSL_MODE: 'disable' },
    { DATABASE_URL: hosted, DATABASE_SSL_MODE: 'no-verify' },
    { DATABASE_URL: `${hosted}?sslmode=no-verify`, DATABASE_SSL_MODE: 'verify-full' },
    { DATABASE_URL: `${hosted}?host=external.test`, DATABASE_SSL_MODE: 'verify-full' },
  ])('rejects unsafe direct construction before a pool can connect', (configuration) => {
    expect(() => new DatabaseService(new ConfigService(configuration))).toThrow();
    expect(pool.construct).not.toHaveBeenCalled();
  });
  it('retains explicit non-TLS loopback PostgreSQL for local development', () => {
    new DatabaseService(new ConfigService({ DATABASE_URL: 'postgres://local:local@[::1]:5433/caredesk', DATABASE_SSL_MODE: 'disable' }));
    expect(pool.construct).toHaveBeenCalledWith(expect.objectContaining({ ssl: false }));
  });
});
