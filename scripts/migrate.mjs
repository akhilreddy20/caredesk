import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { databaseTarget } from './storage-policy.cjs';
import { loadMigrationCatalog, runMigrations } from './migration-runner.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: join(repoRoot, '.env'), quiet: true });

const { DATABASE_URL, DATABASE_SSL_MODE = 'verify-full', DATABASE_SSL_CA } = process.env;
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Configure PostgreSQL using .env.example.');
}
if (!['verify-full', 'disable'].includes(DATABASE_SSL_MODE)) {
  throw new Error('DATABASE_SSL_MODE must be verify-full or disable.');
}

// The same no-I/O policy is used by startup, the socket guard and this pre-build CLI.
databaseTarget(DATABASE_URL, DATABASE_SSL_MODE);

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
try {
  const catalog = await loadMigrationCatalog(repoRoot);
  await client.connect();
  connected = true;
  const result = await runMigrations(client, catalog);
  for (const name of result.applied) console.log(`Applied ${name}`);
  console.log(result.applied.length === 0 ? 'Database is up to date.' : `Committed ${result.applied.length} migration(s) using ${result.history} history.`);
} catch (error) {
  // Do not emit connection URLs, passwords, or a database error's query parameters.
  const safeMessage = error instanceof Error
    ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, '[database URL redacted]')
    : 'Unknown migration failure';
  console.error(`Migration failed: ${safeMessage}`);
  process.exitCode = 1;
} finally {
  if (connected) await client.end();
}
