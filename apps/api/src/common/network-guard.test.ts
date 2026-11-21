import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { allowedGoogleUrl, assertHttpAllowed, installNetworkGuard } from './network-guard';

describe('local-only network boundary', () => {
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
  it('blocks direct sockets except exact Google hosts and configured loopback storage ports', () => {
    const socket = new net.Socket();
    const original = vi.spyOn(net.Socket.prototype, 'connect').mockReturnValue(socket);
    restore = installNetworkGuard({ databaseUrl: 'postgres://local:local@127.0.0.1:5432/caredesk', redisUrl: 'redis://localhost:6379' });
    expect(() => socket.connect({ host: '203.0.113.20', port: 443 })).toThrow('blocked');
    expect(() => socket.connect({ host: '127.0.0.1', port: 11434 })).toThrow('blocked');
    expect(() => socket.connect({ host: 'localhost', port: 6379 })).not.toThrow();
    expect(() => socket.connect({ host: '127.0.0.1', port: 5432 })).not.toThrow();
    expect(() => socket.connect({ host: 'www.googleapis.com', port: 443 })).not.toThrow();
    expect(original).toHaveBeenCalledTimes(3);
    expect(() => installNetworkGuard({ databaseUrl: 'postgres://user:secret@remote.test:5432/db' })).toThrow('blocked');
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
