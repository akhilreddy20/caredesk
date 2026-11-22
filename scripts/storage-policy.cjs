'use strict';

// Shared by TypeScript startup and the pre-build migration CLI. No I/O or network.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const SUPABASE_DIRECT = /^db\.[a-z0-9]{8,64}\.supabase\.co$/;
const SUPABASE_POOLER = /^aws-\d+-[a-z]{2}(?:-[a-z]+)+-\d+\.pooler\.supabase\.com$/;
// AWS-owned instance and cluster endpoint forms only. This does not prove
// account ownership; runtime permits only the exact configured host/port and
// the database client must verify that host against the server certificate.
const RDS_POSTGRES = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?\.((?:cluster-(?:ro-|custom-)?)?[a-z0-9]+)\.[a-z]{2}(?:-[a-z]+)+-\d+\.rds\.amazonaws\.com$/;

function isRdsPostgresHost(hostname) {
  const match = RDS_POSTGRES.exec(hostname);
  return !!match && match[1].length <= 63;
}

function normalizeSocketHost(host) {
  return String(host).toLowerCase().replace(/^\[([^\]]+)\]$/, '$1');
}

function parseUrl(value, label, protocols, fallbackPort) {
  let url;
  try {
    if (typeof value !== 'string' || /\s/.test(value)) throw new Error();
    url = new URL(value);
  } catch { throw new Error(`${label} must be a valid connection URL with encoded credentials.`); }
  if (!protocols.includes(url.protocol)) throw new Error(`${label} has an unsupported protocol.`);
  // pg-connection-string and Redis URL parsers can turn query values into
  // connection overrides. The authority is the only allowed destination source.
  if (url.search || url.hash) throw new Error(`${label} must not contain query parameters or fragments; configure TLS through DATABASE_SSL_MODE and DATABASE_SSL_CA.`);
  const hostname = normalizeSocketHost(url.hostname);
  const port = Number(url.port || fallbackPort);
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${label} must specify a valid host and port.`);
  return { url, hostname, port };
}

function databaseTarget(value, sslMode = 'verify-full') {
  if (!['verify-full', 'disable'].includes(sslMode)) throw new Error('DATABASE_SSL_MODE must be verify-full or disable.');
  const { hostname, port } = parseUrl(value, 'DATABASE_URL', ['postgres:', 'postgresql:'], 5432);
  if (LOOPBACK_HOSTS.has(hostname)) return { hostname, port, location: 'loopback', tls: sslMode === 'verify-full' };
  // The event Compose stack exposes this exact service only on a private network.
  // A service name does not prove isolation: verified TLS authenticates its peer.
  if (hostname === 'postgres' && port === 5432) {
    if (sslMode !== 'verify-full') throw new Error('Docker PostgreSQL requires DATABASE_SSL_MODE=verify-full.');
    return { hostname, port, location: 'private-docker', tls: true };
  }
  if (isRdsPostgresHost(hostname) && port === 5432) {
    if (sslMode !== 'verify-full') throw new Error('Amazon RDS requires DATABASE_SSL_MODE=verify-full.');
    return { hostname, port, location: 'rds', tls: true };
  }
  if (!(SUPABASE_DIRECT.test(hostname) || SUPABASE_POOLER.test(hostname)) || port !== 5432) {
    throw new Error('DATABASE_URL must use loopback PostgreSQL, the private Docker service postgres:5432, a configured Supabase direct/session-pooler host, or a standard Amazon RDS endpoint on port 5432.');
  }
  if (sslMode !== 'verify-full') throw new Error('Hosted Supabase requires DATABASE_SSL_MODE=verify-full.');
  return { hostname, port, location: 'supabase', tls: true };
}

function redisTarget(value) {
  const { url, hostname, port } = parseUrl(value, 'REDIS_URL', ['redis:', 'rediss:'], 6379);
  if (LOOPBACK_HOSTS.has(hostname)) return { hostname, port, location: 'loopback', tls: url.protocol === 'rediss:' };
  if (hostname === 'redis' && port === 6379) return { hostname, port, location: 'private-docker', tls: url.protocol === 'rediss:' };
  throw new Error('REDIS_URL must use loopback Redis or the private Docker service redis:6379.');
}

module.exports = { databaseTarget, redisTarget, normalizeSocketHost };
