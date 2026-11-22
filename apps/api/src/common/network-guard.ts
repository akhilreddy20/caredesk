import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';
import { databaseTarget, normalizeSocketHost, redisTarget } from '../../../../scripts/storage-policy.cjs';

const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);
const GOOGLE_PATHS: Readonly<Record<string, readonly RegExp[]>> = {
  'www.googleapis.com': [/^\/drive\/v3\//, /^\/gmail\/v1\//, /^\/oauth2\/v[13]\/(?:certs|userinfo|tokeninfo)$/],
  'gmail.googleapis.com': [/^\/gmail\/v1\//],
  'oauth2.googleapis.com': [/^\/(?:token|tokeninfo|revoke)$/],
  'accounts.google.com': [/^\/o\/oauth2\/(?:token|revoke)$/],
};

export interface NetworkGuardOptions {
  databaseUrl?: string;
  databaseSslMode?: 'verify-full' | 'disable';
  redisUrl?: string;
  /** Only a test harness may supply its own HTTP server port. Production supplies none. */
  testHttpPorts?: readonly number[];
}

export class OutboundNetworkBlockedError extends Error {
  constructor() { super('Outbound request blocked: only the required Google APIs and configured storage destinations are permitted.'); }
}

export function allowedGoogleUrl(value: URL, method = 'GET'): boolean {
  if (value.protocol !== 'https:' || (value.port && value.port !== '443') || value.username || value.password) return false;
  if (!GOOGLE_PATHS[value.hostname]?.some((pattern) => pattern.test(value.pathname))) return false;
  const tokenEndpoint = ['oauth2.googleapis.com', 'accounts.google.com'].includes(value.hostname);
  return tokenEndpoint ? ['GET', 'POST'].includes(method.toUpperCase()) : method.toUpperCase() === 'GET';
}

export function assertHttpAllowed(value: string | URL, options: NetworkGuardOptions = {}, method = 'GET'): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new OutboundNetworkBlockedError(); }
  if (allowedGoogleUrl(url, method)) return url;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname) && !url.username && !url.password
    && options.testHttpPorts?.includes(Number(url.port || 80))) return url;
  throw new OutboundNetworkBlockedError();
}

function tuple(hostname: string, port: number): string {
  return JSON.stringify([normalizeSocketHost(hostname), port]);
}

function permittedSockets(options: NetworkGuardOptions): Set<string> {
  const destinations = new Set(Object.keys(GOOGLE_PATHS).map((hostname) => tuple(hostname, 443)));
  try {
    const storage = [
      ...(options.databaseUrl ? [databaseTarget(options.databaseUrl, options.databaseSslMode)] : []),
      ...(options.redisUrl ? [redisTarget(options.redisUrl)] : []),
    ];
    for (const { hostname, port } of storage) destinations.add(tuple(hostname, port));
    for (const port of options.testHttpPorts ?? []) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid test port');
      LOOPBACK.forEach((hostname) => destinations.add(tuple(hostname, port)));
    }
  } catch { throw new OutboundNetworkBlockedError(); }
  return destinations;
}

function requestTarget(args: unknown[], protocol: 'http:' | 'https:'): { url: URL; method: string } {
  let url: URL;
  let options: Record<string, unknown> = {};
  const first = args[0];
  if (typeof first === 'string' || first instanceof URL) {
    url = new URL(first);
    if (args[1] && typeof args[1] === 'object') options = args[1] as Record<string, unknown>;
  } else {
    options = first && typeof first === 'object' ? first as Record<string, unknown> : {};
    const hostname = String(options.hostname ?? options.host ?? 'localhost');
    const host = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
    url = new URL(`${String(options.protocol ?? protocol)}//${host}${options.port ? `:${String(options.port)}` : ''}${String(options.path ?? '/')}`);
  }
  if (options.socketPath || options.createConnection || options.lookup || options.checkServerIdentity
    || options.rejectUnauthorized === false) throw new OutboundNetworkBlockedError();
  // Validate the effective options, including overrides used by node-fetch/gaxios.
  if (typeof first === 'string' || first instanceof URL) {
    if (options.protocol !== undefined) url.protocol = String(options.protocol);
    if (options.hostname !== undefined) url.hostname = String(options.hostname);
    else if (options.host !== undefined) url.host = String(options.host);
    if (options.port !== undefined) url.port = String(options.port);
    if (options.path !== undefined) {
      const path = String(options.path);
      if (!path.startsWith('/') || path.startsWith('//')) throw new OutboundNetworkBlockedError();
      url = new URL(path, url.origin);
    }
  }
  if (options.auth) throw new OutboundNetworkBlockedError();
  if (options.servername && options.servername !== url.hostname) throw new OutboundNetworkBlockedError();
  const headers = options.headers;
  const names = headers instanceof Headers ? [...headers.keys()] : Array.isArray(headers)
    ? headers.filter((_entry, index) => index % 2 === 0).map(String)
    : headers && typeof headers === 'object' ? Object.keys(headers) : [];
  if (names.some((key) => ['host', ':authority'].includes(key.toLowerCase()))) throw new OutboundNetworkBlockedError();
  return { url, method: String(options.method ?? 'GET') };
}

/** Process-level defense for the supported Node transports; this is not an OS firewall. */
export function installNetworkGuard(options: NetworkGuardOptions = {}): () => void {
  const permittedDestinations = permittedSockets(options);
  const original = { fetch: globalThis.fetch, httpRequest: http.request, httpGet: http.get,
    httpsRequest: https.request, httpsGet: https.get, connect: net.Socket.prototype.connect };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const value = input instanceof Request ? input.url : input;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    assertHttpAllowed(value, options, method);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (headers.has('host')) throw new OutboundNetworkBlockedError();
    // Even a redirect from an allowed Google URL must never silently change destination.
    return original.fetch(input, { ...init, redirect: 'error' });
  }) as typeof fetch;

  const guardedRequest = (transport: 'http:' | 'https:', request: typeof http.request) => function (...args: unknown[]) {
    const target = requestTarget(args, transport);
    assertHttpAllowed(target.url, options, target.method);
    return Reflect.apply(request, transport === 'http:' ? http : https, args);
  } as typeof http.request;
  http.request = guardedRequest('http:', original.httpRequest);
  https.request = guardedRequest('https:', original.httpsRequest);
  http.get = ((...args: unknown[]) => { const request = Reflect.apply(http.request, http, args); request.end(); return request; }) as typeof http.get;
  https.get = ((...args: unknown[]) => { const request = Reflect.apply(https.request, https, args); request.end(); return request; }) as typeof https.get;

  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    // Node sometimes supplies its already-normalized [options, callback] tuple.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const connection: Record<string, unknown> = first && typeof first === 'object' ? first as Record<string, unknown> : {
      port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost',
    };
    const hostname = normalizeSocketHost(connection.host ?? connection.hostname ?? 'localhost');
    const port = Number(connection.port);
    // Node's normal TLS socket supplies its built-in identity checker here.
    // Reject custom checkers, but do not block TLS-verified Redis connections.
    if (connection.path || connection.lookup || connection.createConnection
      || (connection.checkServerIdentity !== undefined && connection.checkServerIdentity !== tls.checkServerIdentity)
      || connection.rejectUnauthorized === false
      || (connection.servername && normalizeSocketHost(connection.servername) !== hostname)
      || !permittedDestinations.has(tuple(hostname, port))) throw new OutboundNetworkBlockedError();
    return Reflect.apply(original.connect, this, args);
  } as typeof net.Socket.prototype.connect;
  syncBuiltinESMExports();
  return () => {
    globalThis.fetch = original.fetch;
    http.request = original.httpRequest; http.get = original.httpGet;
    https.request = original.httpsRequest; https.get = original.httpsGet;
    net.Socket.prototype.connect = original.connect;
    syncBuiltinESMExports();
  };
}
