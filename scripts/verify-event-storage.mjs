// Run by the event Compose one-off verify service. Never prints credentials.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import pg from 'pg';
import { databaseTarget, redisTarget } from './storage-policy.cjs';

const requireApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
const Redis = requireApi('ioredis');
let stage = 'configuration';
let database;
let redis;
let plaintext;

try {
  const dbUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (databaseTarget(dbUrl, process.env.DATABASE_SSL_MODE).location !== 'private-docker'
    || !redisTarget(redisUrl).tls || redisTarget(redisUrl).location !== 'private-docker') {
    throw new Error('Event storage must use the private TLS services.');
  }
  if (!process.env.DATABASE_SSL_CA || process.env.NODE_EXTRA_CA_CERTS !== process.env.DATABASE_SSL_CA) {
    throw new Error('Both database clients must load the generated CA.');
  }
  const ca = await readFile(process.env.DATABASE_SSL_CA, 'utf8');

  stage = 'PostgreSQL verified TLS and restricted application role';
  database = new pg.Client({ connectionString: dbUrl, ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 8000 });
  await database.connect();
  const { rows: [identity] } = await database.query(`
    SELECT current_user AS username, current_database() AS database,
      r.rolsuper, r.rolcreatedb, r.rolcreaterole,
      s.ssl, s.version
    FROM pg_roles r CROSS JOIN pg_stat_ssl s
    WHERE r.rolname = current_user AND s.pid = pg_backend_pid()`);
  if (identity?.username !== 'caredesk' || identity.database !== 'caredesk'
    || identity.rolsuper || identity.rolcreatedb || identity.rolcreaterole
    || !identity.ssl || !['TLSv1.2', 'TLSv1.3'].includes(identity.version)) {
    throw new Error('Unexpected PostgreSQL role or transport.');
  }
  console.log(`PASS: PostgreSQL verified ${identity.version}; dedicated non-superuser caredesk role.`);

  stage = 'migrations and vector-free database';
  const { rows: [schema] } = await database.query(`SELECT
    to_regclass('public.users') IS NOT NULL AS users,
    to_regclass('public.action_items') IS NOT NULL AS actions,
    to_regclass('public.correction_rules') IS NOT NULL AS corrections,
    NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='vector') AS no_vector`);
  if (!schema.users || !schema.actions || !schema.corrections || !schema.no_vector) {
    throw new Error('Run the migrations before verifying the schema.');
  }
  console.log('PASS: CareDesk schema is present; no vector extension is installed.');

  stage = 'PostgreSQL rejects plaintext connections';
  plaintext = new pg.Client({ connectionString: dbUrl, ssl: false, connectionTimeoutMillis: 3000 });
  let rejected = false;
  try { await plaintext.connect(); }
  catch (error) { rejected = error?.code === '28000'; }
  finally { await plaintext.end().catch(() => undefined); plaintext = undefined; }
  if (!rejected) throw new Error('PostgreSQL did not reject plaintext through the expected HBA rule.');
  console.log('PASS: PostgreSQL rejects unencrypted TCP connections.');

  stage = 'Redis verified TLS and authentication';
  // NODE_EXTRA_CA_CERTS is loaded before this process starts, as in the API.
  redis = new Redis(redisUrl, { lazyConnect: true, tls: {}, connectTimeout: 5000,
    commandTimeout: 5000, retryStrategy: () => null, maxRetriesPerRequest: 1, enableOfflineQueue: false });
  redis.on('error', () => undefined);
  await redis.connect();
  if (await redis.ping() !== 'PONG' || !redis.connector.stream?.encrypted || !redis.connector.stream.authorized) {
    throw new Error('Redis did not establish an authenticated, verified TLS connection.');
  }
  console.log('PASS: Redis authenticated over verified TLS.');
  const redisConnection = new URL(redisUrl);
  redisConnection.password = '';
  redisConnection.username = '';
  const unauthenticated = new Redis(redisConnection.toString(), { lazyConnect: true, tls: {},
    connectTimeout: 3000, commandTimeout: 3000, retryStrategy: () => null,
    maxRetriesPerRequest: 1, enableOfflineQueue: false, enableReadyCheck: false });
  unauthenticated.on('error', () => undefined);
  let requiresAuthentication = false;
  try {
    await unauthenticated.connect();
    await unauthenticated.ping();
  } catch (error) { requiresAuthentication = String(error?.message ?? '').includes('NOAUTH'); }
  finally { unauthenticated.disconnect(); }
  if (!requiresAuthentication) throw new Error('Redis did not reject the unauthenticated client.');
  console.log('PASS: Redis rejects clients without the generated password.');
  console.log('SUCCESS: Private event storage and migrations verified. The public application is not started by this check.');
} catch (error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,24}$/.test(error.code) ? ` (${error.code})` : '';
  console.error(`FAIL: ${stage}${code}. Credentials and document data are not printed.`);
  process.exitCode = 1;
} finally {
  redis?.disconnect();
  await plaintext?.end().catch(() => undefined);
  await database?.end().catch(() => undefined);
}
