import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const BASELINE_NAME = 'baselines/0003_full_text.sql';
export const SUPERSEDED_MIGRATIONS = Object.freeze([
  '0001_caredesk_phase1.sql',
  '0002_processing_actions.sql',
  '0003_model_free_processing.sql',
]);

function migrationFile(name, sql) {
  return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') };
}

/** Read immutable files before opening a transaction; no SQL is rewritten. */
export async function loadMigrationCatalog(repoRoot) {
  const migrationDir = join(repoRoot, 'supabase', 'migrations');
  const names = (await readdir(migrationDir))
    .filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (!SUPERSEDED_MIGRATIONS.every((name, index) => names[index] === name)) {
    throw new Error('The original migration chain is missing or reordered. Restore the checked-in migration files.');
  }
  const migrations = await Promise.all(names.map(async (name) =>
    migrationFile(name, await readFile(join(migrationDir, name), 'utf8'))));
  const baseline = migrationFile(BASELINE_NAME,
    await readFile(join(repoRoot, 'supabase', BASELINE_NAME), 'utf8'));
  return { baseline, migrations };
}

/** A history has exactly one origin: the real baseline or the original chain. */
export function planMigrations(catalog, appliedRows) {
  const files = new Map([catalog.baseline, ...catalog.migrations].map((file) => [file.name, file]));
  const applied = new Map();
  for (const row of appliedRows) {
    if (applied.has(row.name)) throw new Error('The migration ledger contains duplicate entries.');
    const file = files.get(row.name);
    if (!file) throw new Error('An applied migration is missing from the checkout. Restore the complete migration history.');
    if (file.sha256 !== row.sha256) {
      throw new Error(`Applied migration was modified: ${file.name}. Restore it and create a new migration instead.`);
    }
    applied.set(row.name, row.sha256);
  }

  const usesBaseline = applied.size === 0 || applied.has(BASELINE_NAME);
  if (usesBaseline && SUPERSEDED_MIGRATIONS.some((name) => applied.has(name))) {
    throw new Error('The migration ledger mixes the full-text baseline with superseded migrations. No changes were applied.');
  }
  const sequence = usesBaseline
    ? [catalog.baseline, ...catalog.migrations.filter((file) => !SUPERSEDED_MIGRATIONS.includes(file.name))]
    : catalog.migrations;
  let foundPending = false;
  for (const file of sequence) {
    if (!applied.has(file.name)) foundPending = true;
    else if (foundPending) {
      throw new Error('The migration ledger has a gap. Restore its original history before applying more migrations.');
    }
  }
  return {
    history: usesBaseline ? 'full-text-baseline' : 'legacy',
    pending: sequence.filter((file) => !applied.has(file.name)),
  };
}

async function assertEmptyApplicationSchema(client) {
  // A missing/empty ledger is not permission to adopt tables created by another
  // application or by an unrecorded manual migration. Extension-owned routines
  // (e.g. an existing managed pgcrypto install) are not application objects.
  const { rows } = await client.query(`
    SELECT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S')
        AND c.relname<>'caredesk_schema_migrations'
      UNION ALL
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass
          AND d.objid=p.oid AND d.deptype='e'
      )
      UNION ALL
      SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname='public' AND t.typtype IN ('d','e','r','m') AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass
          AND d.objid=t.oid AND d.deptype='e'
      )
    ) AS occupied
  `);
  if (rows[0]?.occupied !== false) {
    throw new Error('An empty migration ledger requires an empty public application schema. Existing data was not adopted or modified; restore its migration ledger or use a new database.');
  }
}

/** The caller owns the connected PostgreSQL client. Changes commit together. */
export async function runMigrations(client, catalog) {
  await client.query('BEGIN');
  try {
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
    const { rows } = await client.query('SELECT name, sha256 FROM public.caredesk_schema_migrations');
    const plan = planMigrations(catalog, rows);
    if (rows.length === 0) await assertEmptyApplicationSchema(client);
    for (const file of plan.pending) {
      await client.query(file.sql);
      await client.query(
        'INSERT INTO public.caredesk_schema_migrations (name, sha256) VALUES ($1, $2)',
        [file.name, file.sha256],
      );
    }
    await client.query('COMMIT');
    return { history: plan.history, applied: plan.pending.map((file) => file.name) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
