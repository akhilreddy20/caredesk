import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { allowedGoogleUrl, assertHttpAllowed, installNetworkGuard } from './network-guard';

describe('AI-free Google and configured-storage network boundary', () => {
  let restore: (() => void) | undefined;
  afterEach(() => { restore?.(); restore = undefined; vi.restoreAllMocks(); });

  it.each([
    'https://www.googleapis.com/drive/v3/files?fields=id',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages',
    'https://www.googleapis.com/oauth2/v1/certs',
  ])('permits read-only Google source/authentication URL %s', (value) => {
    expect(allowedGoogleUrl(new URL(value))).toBe(true);
    expect(assertHttpAllowed(value).href).toBe(new URL(value).href);
  });
  it('allows token exchange and rejects Drive/Gmail write requests', () => {
    expect(allowedGoogleUrl(new URL('https://oauth2.googleapis.com/token'), 'POST')).toBe(true);
    expect(allowedGoogleUrl(new URL('https://oauth2.googleapis.com/revoke'), 'POST')).toBe(true);
    expect(allowedGoogleUrl(new URL('https://www.googleapis.com/drive/v3/files'), 'POST')).toBe(false);
    expect(allowedGoogleUrl(new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages/send'), 'POST')).toBe(false);
  });
  it.each([
    'https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/responses',
    'https://generativelanguage.googleapis.com/v1beta/models', 'https://aiplatform.googleapis.com/v1/projects',
    'https://www.googleapis.com/not-drive/v1', 'https://www.googleapis.com.evil.test/drive/v3/files',
    'https://www.googleapis.com:8443/drive/v3/files', 'https://user:password@www.googleapis.com/drive/v3/files',
    'http://www.googleapis.com/drive/v3/files', 'http://127.0.0.1:11434/api/generate',
    'http://localhost:1234/v1/chat/completions', 'data:text/plain,secret',
  ])('blocks %s before a transport can run', (value) => {
    expect(() => assertHttpAllowed(value)).toThrow('Outbound request blocked');
  });
  it('wraps native fetch with forced redirect rejection and no forbidden request attempt', async () => {
    const original = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    restore = installNetworkGuard();
    await expect(fetch('https://api.openai.com/v1/responses')).rejects.toThrow('blocked');
    expect(original).not.toHaveBeenCalled();
    await fetch('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'follow' });
    expect(original).toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.objectContaining({ redirect: 'error' }));
    await expect(fetch('https://oauth2.googleapis.com/token', { headers: { Host: 'different.test' } })).rejects.toThrow('blocked');
    expect(original).toHaveBeenCalledTimes(1);
  });
  it('guards node:http/https, including effective URL overrides used by Google clients', () => {
    const request = { end: vi.fn() } as unknown as http.ClientRequest;
    const original = vi.spyOn(https, 'request').mockReturnValue(request);
    restore = installNetworkGuard();
    expect(() => https.request('https://api.openai.com/v1/responses')).toThrow('blocked');
    expect(() => http.request('http://127.0.0.1:11434/api/chat')).toThrow('blocked');
    expect(() => https.request('https://www.googleapis.com/drive/v3/files', { hostname: 'api.openai.com', path: '/v1/responses' })).toThrow('blocked');
    expect(() => https.request('https://www.googleapis.com/drive/v3/files', { path: '/drive/v3/files?pageSize=10', method: 'GET' })).not.toThrow();
    expect(original).toHaveBeenCalledTimes(1);
    expect(() => https.request({ hostname: 'www.googleapis.com', path: '/drive/v3/files', headers: { Host: 'other.test' } })).toThrow('blocked');
    expect(() => https.request({ hostname: 'www.googleapis.com', path: '/drive/v3/files', headers: ['Host', 'other.test'] })).toThrow('blocked');
    expect(() => https.request({ hostname: 'www.googleapis.com', path: '/drive/v3/files', servername: 'generativelanguage.googleapis.com' })).toThrow('blocked');
    expect(() => https.request({ hostname: 'www.googleapis.com', path: '/drive/v3/files', rejectUnauthorized: false })).toThrow('blocked');
  });
  it('blocks direct sockets except exact Google hosts and configured storage tuples', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    restore = installNetworkGuard({ databaseUrl: 'postgres://local:local@127.0.0.1:5432/caredesk', redisUrl: 'redis://localhost:6379' });
    expect(() => socket.connect({ host: '203.0.113.20', port: 443 })).toThrow('blocked');
    expect(() => socket.connect({ host: '127.0.0.1', port: 11434 })).toThrow('blocked');
    expect(() => socket.connect({ host: 'localhost', port: 6379 })).not.toThrow();
    expect(() => socket.connect({ host: '127.0.0.1', port: 5432 })).not.toThrow();
    expect(() => socket.connect({ host: 'localhost', port: 5432 })).toThrow('blocked');
    expect(() => socket.connect({ host: '127.0.0.1', port: 6379 })).toThrow('blocked');
    expect(() => socket.connect({ host: 'www.googleapis.com', port: 443 })).not.toThrow();
    expect(original).toHaveBeenCalledTimes(3);
    expect(() => installNetworkGuard({ databaseUrl: 'postgres://user:secret@remote.test:5432/db' })).toThrow('blocked');
  });
  it('permits only the chosen Supabase socket and private Docker Redis, without granting HTTP access', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    const host = 'aws-0-ap-south-1.pooler.supabase.com';
    const options = { databaseUrl: `postgres://postgres:secret@${host}:5432/postgres`, databaseSslMode: 'verify-full' as const,
      redisUrl: 'redis://redis:6379' };
    restore = installNetworkGuard(options);
    expect(() => socket.connect({ host, port: 5432 })).not.toThrow();
    expect(() => socket.connect({ host: 'redis', port: 6379 })).not.toThrow();
    expect(original).toHaveBeenCalledTimes(2);
    for (const [hostname, port] of [[host, 6543], [host, 443], ['aws-1-ap-south-1.pooler.supabase.com', 5432],
      ['db.abcdefghijklmnopqrst.supabase.co', 5432], ['127.0.0.1', 5432], ['redis', 5432], ['api.openai.com', 5432]] as const) {
      expect(() => socket.connect({ host: hostname, port })).toThrow('blocked');
    }
    for (const value of [`https://${host}:5432`, `https://${host}`, 'http://redis:6379']) {
      expect(() => assertHttpAllowed(value, options)).toThrow('blocked');
    }
    expect(() => socket.connect({ host, port: 5432, lookup: (() => undefined) as unknown as typeof import('node:dns').lookup })).toThrow('blocked');
  });
  it('permits an exact configured IPv6 loopback destination without opening other local destinations', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    restore = installNetworkGuard({ databaseUrl: 'postgres://local:local@[::1]:5433/caredesk', databaseSslMode: 'disable' });
    expect(() => socket.connect({ host: '::1', port: 5433 })).not.toThrow();
    expect(() => socket.connect({ host: '127.0.0.1', port: 5433 })).toThrow('blocked');
    expect(() => socket.connect({ host: '::1', port: 5432 })).toThrow('blocked');
    expect(original).toHaveBeenCalledTimes(1);
  });
  it('permits only configured Docker storage sockets without allowing HTTP, peer overrides or other private hosts', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    const options = { databaseUrl: 'postgres://caredesk:synthetic-only@postgres:5432/caredesk',
      databaseSslMode: 'verify-full' as const, redisUrl: 'rediss://:synthetic-only@redis:6379' };
    restore = installNetworkGuard(options);
    expect(() => socket.connect({ host: 'postgres', port: 5432 })).not.toThrow();
    expect(() => socket.connect({ host: 'redis', port: 6379 })).not.toThrow();
    for (const [host, port] of [['postgres', 443], ['postgres', 5433], ['redis', 6380], ['redis', 5432],
      ['postgres.external.test', 5432], ['redis.external.test', 6379], ['another-db', 5432],
      ['10.0.0.2', 5432], ['127.0.0.1', 5432], ['api.anthropic.com', 443]] as const) {
      expect(() => socket.connect({ host, port })).toThrow('blocked');
    }
    for (const [host, port] of [['postgres', 5432], ['redis', 6379]] as const) {
      expect(() => socket.connect({ host, port, rejectUnauthorized: false } as net.NetConnectOpts)).toThrow('blocked');
      expect(() => socket.connect({ host, port, servername: 'external.test' } as net.NetConnectOpts)).toThrow('blocked');
      expect(() => socket.connect({ host, port, lookup: (() => undefined) as unknown as typeof import('node:dns').lookup })).toThrow('blocked');
    }
    for (const value of ['https://postgres:5432', 'http://redis:6379', 'https://api.anthropic.com/v1/messages']) {
      expect(() => assertHttpAllowed(value, options)).toThrow('blocked');
    }
    expect(original).toHaveBeenCalledTimes(2);
  });
  it('allows Node built-in TLS hostname checks for configured Redis, never custom or disabled verification', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    restore = installNetworkGuard({ redisUrl: 'rediss://:synthetic-only@redis:6379' });
    const secure = { host: 'redis', port: 6379, checkServerIdentity: tls.checkServerIdentity };
    expect(() => socket.connect(secure as net.NetConnectOpts)).not.toThrow();
    expect(() => socket.connect({ ...secure, checkServerIdentity: () => undefined } as net.NetConnectOpts)).toThrow('blocked');
    expect(() => socket.connect({ ...secure, rejectUnauthorized: false } as net.NetConnectOpts)).toThrow('blocked');
    expect(() => socket.connect({ ...secure, port: 6380 } as net.NetConnectOpts)).toThrow('blocked');
    expect(original).toHaveBeenCalledTimes(1);
  });
  it('permits only the configured RDS socket, without allowing AWS HTTP or other database hosts', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    const host = 'caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com';
    const options = { databaseUrl: `postgres://caredesk:synthetic-only@${host}:5432/caredesk`, databaseSslMode: 'verify-full' as const };
    restore = installNetworkGuard(options);
    expect(() => socket.connect({ host, port: 5432 })).not.toThrow();
    for (const [hostname, port] of [[host, 443], [host, 5433],
      ['another-db.abcdefghijkl.us-west-2.rds.amazonaws.com', 5432],
      ['caredesk-demo.cluster-abcdefghijkl.us-west-2.rds.amazonaws.com', 5432],
      ['db.abcdefghijklmnopqrst.supabase.co', 5432], ['127.0.0.1', 5432],
      ['bedrock-runtime.us-west-2.amazonaws.com', 443], ['api.anthropic.com', 443]] as const) {
      expect(() => socket.connect({ host: hostname, port })).toThrow('blocked');
    }
    expect(() => socket.connect({ host, port: 5432, rejectUnauthorized: false } as net.NetConnectOpts)).toThrow('blocked');
    for (const url of [`https://${host}:5432`, `https://${host}`, 'https://bedrock-runtime.us-west-2.amazonaws.com/model/test/invoke']) {
      expect(() => assertHttpAllowed(url, options)).toThrow('blocked');
    }
    expect(original).toHaveBeenCalledTimes(1);
  });
  it.each([
    { databaseUrl: 'postgres://postgres:secret@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', databaseSslMode: 'disable' as const },
    { databaseUrl: 'postgres://postgres:secret@db.abcdefghijklmnopqrst.supabase.co:5432/postgres?host=external.test' },
    { databaseUrl: 'postgres://postgres:secret@localhost:5432/postgres?sslmode=no-verify' },
    { databaseUrl: 'postgres://caredesk:synthetic-only@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com:5432/caredesk', databaseSslMode: 'disable' as const },
    { databaseUrl: 'postgres://caredesk:synthetic-only@caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com:5432/caredesk?host=external.test' },
    { databaseUrl: 'postgres://caredesk:synthetic-only@postgres:5432/caredesk', databaseSslMode: 'disable' as const },
    { databaseUrl: 'postgres://caredesk:synthetic-only@postgres:5432/caredesk?host=external.test' },
    { redisUrl: 'redis://redis:6379?host=external.test' },
    { redisUrl: 'rediss://redis:6379?rejectUnauthorized=false' },
    { redisUrl: 'rediss://cache.example.test:6379' },
  ])('rejects unapproved storage configuration before installing a guard', (options) => {
    const priorFetch = globalThis.fetch;
    expect(() => installNetworkGuard(options)).toThrow('blocked');
    expect(globalThis.fetch).toBe(priorFetch);
  });
  it('allows an explicit test server while still blocking unrelated loopback ports', async () => {
    const server = http.createServer((_request, response) => response.end('local-test'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    restore = installNetworkGuard({ testHttpPorts: [address.port] });
    try {
      expect(await (await fetch(`http://127.0.0.1:${address.port}/test`)).text()).toBe('local-test');
      await expect(fetch('http://127.0.0.1:11434/api/chat')).rejects.toThrow('blocked');
    } finally { restore(); restore = undefined; await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
});
