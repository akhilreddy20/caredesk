import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: join(repoRoot, '.env'), quiet: true });

const { DATABASE_URL, DATABASE_SSL_MODE = 'verify-full', DATABASE_SSL_CA } = process.env;
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Configure the local PostgreSQL service using .env.example.');
}
if (!['verify-full', 'disable'].includes(DATABASE_SSL_MODE)) {
  throw new Error('DATABASE_SSL_MODE must be verify-full or disable.');
}

let connectionUrl;
try { connectionUrl = new URL(DATABASE_URL); }
catch { throw new Error('DATABASE_URL must be a valid local PostgreSQL URL.'); }
if (!['postgres:', 'postgresql:'].includes(connectionUrl.protocol)) {
  throw new Error('DATABASE_URL must use postgres:// or postgresql://.');
}
// node-postgres URL SSL parameters can silently replace an explicit SSL object.
// Reject them so DATABASE_SSL_MODE remains the single auditable TLS control.
for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl']) {
  if (connectionUrl.searchParams.has(key)) {
    throw new Error(`Remove ${key} from DATABASE_URL; use DATABASE_SSL_MODE and DATABASE_SSL_CA instead.`);
  }
}
if (!['localhost', '127.0.0.1', '[::1]'].includes(connectionUrl.hostname)) {
  throw new Error('Local-only migrations require loopback PostgreSQL. Remote data has not been changed; export and restore it deliberately before migrating.');
}

const ssl = DATABASE_SSL_MODE === 'verify-full'
  ? {
      rejectUnauthorized: true,
      ...(DATABASE_SSL_CA ? { ca: await readFile(resolve(repoRoot, DATABASE_SSL_CA), 'utf8') } : {}),
    }
  : false;

const client = new pg.Client({
  connectionString: DATABASE_URL,
  ssl,
  application_name: 'caredesk-migrate',
  connectionTimeoutMillis: 15_000,
  statement_timeout: 120_000,
});

let connected = false;
let inTransaction = false;
try {
  await client.connect();
  connected = true;
  await client.query('BEGIN');
  inTransaction = true;
  // All migrations and their checksum records commit together. A concurrent
  // migrator waits for this transaction, then sees the committed migration list.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('caredesk:migrations', 0))");
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.caredesk_schema_migrations (
      name text PRIMARY KEY,
      sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await client.query('ALTER TABLE public.caredesk_schema_migrations ENABLE ROW LEVEL SECURITY');
  await client.query('REVOKE ALL ON public.caredesk_schema_migrations FROM PUBLIC');
  await client.query(`
    DO $$ DECLARE client_role text; BEGIN
      FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
          EXECUTE format('REVOKE ALL ON public.caredesk_schema_migrations FROM %I', client_role);
        END IF;
      END LOOP;
    END $$
  `);
  const migrationDir = join(repoRoot, 'supabase', 'migrations');
  const files = (await readdir(migrationDir)).filter((file) => /^\d+_[a-z0-9_]+\.sql$/.test(file)).sort();
  if (files.length === 0) throw new Error('No SQL migration files were found.');
  const { rows: appliedRows } = await client.query('SELECT name, sha256 FROM public.caredesk_schema_migrations');
  const applied = new Map(appliedRows.map((row) => [row.name, row.sha256]));
  for (const appliedName of applied.keys()) {
    if (!files.includes(appliedName)) throw new Error(`Applied migration is missing from the checkout: ${appliedName}`);
  }
  let count = 0;
  for (const name of files) {
    const sql = await readFile(join(migrationDir, name), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (applied.has(name)) {
      if (applied.get(name) !== checksum) {
        throw new Error(`Applied migration was modified: ${name}. Restore it and create a new migration instead.`);
      }
      continue;
    }
    await client.query(sql);
    await client.query(
      'INSERT INTO public.caredesk_schema_migrations (name, sha256) VALUES ($1, $2)',
      [name, checksum],
    );
    console.log(`Applied ${name}`);
    count += 1;
  }
  await client.query('COMMIT');
  inTransaction = false;
  console.log(count === 0 ? 'Database is up to date.' : `Committed ${count} migration(s).`);
} catch (error) {
  if (inTransaction) await client.query('ROLLBACK').catch(() => undefined);
  // Do not emit connection URLs, passwords, or a database error's query parameters.
  const safeMessage = error instanceof Error
    ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, '[database URL redacted]')
    : 'Unknown migration failure';
  console.error(`Migration failed: ${safeMessage}`);
  process.exitCode = 1;
} finally {
  if (connected) await client.end();
}
