import { describe, expect, it } from 'vitest';
import { databaseTarget, redisTarget } from '../../../../scripts/storage-policy.cjs';

// These are synthetic endpoint shapes; the tests perform no DNS or network I/O.
const host = 'caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com';
const connection = (hostname: string, port = 5432) =>
  `postgresql://caredesk:synthetic-only@${hostname}:${port}/caredesk`;

describe('approved PostgreSQL destinations', () => {
  it('allows the exact Docker PostgreSQL service with verified TLS', () => {
    expect(databaseTarget(connection('postgres')))
      .toEqual({ hostname: 'postgres', port: 5432, location: 'private-docker', tls: true });
    expect(databaseTarget(connection('POSTGRES')))
      .toEqual({ hostname: 'postgres', port: 5432, location: 'private-docker', tls: true });
    expect(() => databaseTarget(connection('postgres'), 'disable')).toThrow('Docker PostgreSQL requires DATABASE_SSL_MODE=verify-full');
  });

  it.each([
    'postgres:5433', 'postgres:443', 'postgres.external.test:5432',
    'postgres.:5432', 'other-postgres:5432', '10.0.0.2:5432',
    'postgres:5432?host=api.openai.com', 'postgres:5432?sslmode=no-verify',
  ])('rejects a Docker PostgreSQL destination or verification override: %s', (destination) => {
    expect(() => databaseTarget(`postgresql://caredesk:synthetic-only@${destination}`)).toThrow('DATABASE_URL');
  });

  it.each([
    host,
    'caredesk-demo.cluster-abcdefghijkl.us-west-2.rds.amazonaws.com',
    'caredesk-demo.cluster-ro-abcdefghijkl.us-east-1.rds.amazonaws.com',
    'caredesk-demo.cluster-custom-abcdefghijkl.ap-south-1.rds.amazonaws.com',
  ])('accepts the verified-TLS RDS endpoint shape %s', (hostname) => {
    expect(databaseTarget(connection(hostname))).toEqual({ hostname, port: 5432, location: 'rds', tls: true });
  });

  it('normalizes case while retaining the exact configured destination', () => {
    expect(databaseTarget(connection(host.toUpperCase()))).toEqual({ hostname: host, port: 5432, location: 'rds', tls: true });
  });

  it.each([
    `${host}.external.test`,
    'caredesk-demo.abcdefghijkl.us-west-2.rds-amazonaws.com',
    'caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com.cn',
    'caredesk-demo.abcdefghijkl.us-west-2.amazonaws.com',
    'caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com.',
    'subdomain.caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com',
    'caredesk-demo.proxy-abcdefghijkl.us-west-2.rds.amazonaws.com',
    'caredesk-demo.abcdefghijkl.rds.amazonaws.com',
    'caredesk-demo.-abcdefghijkl.us-west-2.rds.amazonaws.com',
    'caredesk-demo.abcdefghijkl-.us-west-2.rds.amazonaws.com',
    `caredesk-demo.${'a'.repeat(64)}.us-west-2.rds.amazonaws.com`,
    `${'a'.repeat(64)}.abcdefghijkl.us-west-2.rds.amazonaws.com`,
    '-caredesk.abcdefghijkl.us-west-2.rds.amazonaws.com',
    'caredesk-.abcdefghijkl.us-west-2.rds.amazonaws.com',
    'rds.amazonaws.com',
    'api.openai.com',
    '203.0.113.20',
  ])('rejects a nonstandard or misleading endpoint %s', (hostname) => {
    expect(() => databaseTarget(connection(hostname))).toThrow('DATABASE_URL');
  });

  it.each([443, 5433, 6543])('does not permit an alternate RDS port %d', (port) => {
    expect(() => databaseTarget(connection(host, port))).toThrow('DATABASE_URL');
  });

  it('does not allow unverified or disabled TLS for RDS', () => {
    expect(() => databaseTarget(connection(host), 'disable')).toThrow('Amazon RDS requires DATABASE_SSL_MODE=verify-full');
    expect(() => databaseTarget(connection(host), 'no-verify' as 'verify-full')).toThrow('DATABASE_SSL_MODE');
  });

  it.each(['?sslmode=no-verify', '?sslmode=disable', '?host=external.test', '?hostaddr=127.0.0.1', '#override'])
    ('rejects a connection-string override %s without exposing credentials', (suffix) => {
      expect(() => databaseTarget(`${connection(host)}${suffix}`)).toThrow('DATABASE_URL');
      try { databaseTarget(`${connection(host)}${suffix}`); }
      catch (error) { expect(String(error)).not.toContain('synthetic-only'); }
    });

  it('preserves the existing Supabase and loopback policies', () => {
    expect(databaseTarget(connection('db.abcdefghijklmnopqrst.supabase.co'))).toMatchObject({ location: 'supabase', tls: true });
    expect(databaseTarget(connection('aws-0-ap-south-1.pooler.supabase.com'))).toMatchObject({ location: 'supabase', tls: true });
    expect(databaseTarget('postgresql://local:local@[::1]:5433/caredesk', 'disable'))
      .toEqual({ hostname: '::1', port: 5433, location: 'loopback', tls: false });
  });
});

describe('approved Redis destinations', () => {
  it('recognizes TLS for the private Redis service and preserves existing local development support', () => {
    expect(redisTarget('rediss://:synthetic-only@redis:6379'))
      .toEqual({ hostname: 'redis', port: 6379, location: 'private-docker', tls: true });
    expect(redisTarget('redis://redis:6379'))
      .toEqual({ hostname: 'redis', port: 6379, location: 'private-docker', tls: false });
    expect(redisTarget('rediss://:synthetic-only@127.0.0.1:6380'))
      .toEqual({ hostname: '127.0.0.1', port: 6380, location: 'loopback', tls: true });
  });

  it.each([
    'redis:6380', 'redis:443', 'redis.external.test:6379', 'redis.:6379',
    'other-redis:6379', '10.0.0.2:6379', 'redis:6379?host=external.test',
    'redis:6379?rejectUnauthorized=false', 'redis:6379#override',
  ])('rejects a private Redis destination or TLS override: %s', (destination) => {
    expect(() => redisTarget(`rediss://:synthetic-only@${destination}`)).toThrow('REDIS_URL');
  });
});
