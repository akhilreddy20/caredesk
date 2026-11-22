import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  BASELINE_NAME, SUPERSEDED_MIGRATIONS, loadMigrationCatalog, planMigrations, runMigrations,
} from '../../../scripts/migration-runner.mjs';

interface MigrationFile { name: string; sql: string; sha256: string }
interface MigrationCatalog { baseline: MigrationFile; migrations: MigrationFile[] }
interface LedgerRow { name: string; sha256: string }

const databases: PGlite[] = [];
let catalog: MigrationCatalog;

beforeAll(async () => {
  catalog = await loadMigrationCatalog(fileURLToPath(new URL('../../../', import.meta.url)));
});
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

function database(legacy = false) {
  const db = legacy ? new PGlite({ extensions: { vector } }) : new PGlite();
  databases.push(db);
  return db;
}

function client(db: PGlite, trace: string[] = []) {
  return {
    async query(sql: string, values?: unknown[]) {
      trace.push(sql);
      if (values?.length) return db.query(sql, values);
      // pg accepts unparameterized, multi-statement migrations; PGlite exposes
      // this as exec. The runner still owns the real BEGIN/COMMIT/ROLLBACK.
      const results = await db.exec(sql);
      return results.at(-1) ?? { rows: [] };
    },
  };
}

const ledgerRows = (files: MigrationFile[]): LedgerRow[] => files.map(({ name, sha256 }) => ({ name, sha256 }));

async function seedLegacyHistory(db: PGlite, through: number) {
  await db.exec(`CREATE TABLE public.caredesk_schema_migrations (
    name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
  ); BEGIN;`);
  for (const migration of catalog.migrations.slice(0, through)) {
    await db.exec(migration.sql);
    await db.query('INSERT INTO public.caredesk_schema_migrations(name,sha256) VALUES ($1,$2)',
      [migration.name, migration.sha256]);
  }
  await db.exec('COMMIT');
}

async function publicSchema(db: PGlite) {
  const relations = await db.query(`SELECT c.relname,c.relkind,c.relrowsecurity,c.relacl::text,
      obj_description(c.oid,'pg_class') AS comment
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname<>'caredesk_schema_migrations'
    ORDER BY c.relname`);
  const columns = await db.query(`SELECT c.relname,a.attname,format_type(a.atttypid,a.atttypmod) AS type,
      a.attnotnull,a.attgenerated,pg_get_expr(d.adbin,d.adrelid) AS default_value,
      col_description(c.oid,a.attnum) AS comment
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname<>'caredesk_schema_migrations'
      AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attname`);
  const constraints = await db.query(`SELECT c.relname,k.conname,pg_get_constraintdef(k.oid) AS definition
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname<>'caredesk_schema_migrations' ORDER BY c.relname,k.conname`);
  const indexes = await db.query(`SELECT tablename,indexname,indexdef FROM pg_indexes
    WHERE schemaname='public' AND tablename<>'caredesk_schema_migrations' ORDER BY tablename,indexname`);
  const triggers = await db.query(`SELECT c.relname,t.tgname,pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`);
  const routines = await db.query(`SELECT p.proname,p.proacl::text,pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' ORDER BY p.proname`);
  return { relations: relations.rows, columns: columns.rows, constraints: constraints.rows,
    indexes: indexes.rows, triggers: triggers.rows, routines: routines.rows };
}

describe('full-text baseline migration runner', () => {
  it('boots an empty database without vector and journals only SQL actually executed', async () => {
    const db = database();
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated');
    const trace: string[] = [];
    const result = await runMigrations(client(db, trace), catalog);
    expect(result.history).toBe('full-text-baseline');
    expect(result.applied).toEqual([BASELINE_NAME, ...catalog.migrations.slice(3).map((file) => file.name)]);
    const journal = await db.query<LedgerRow>('SELECT name,sha256 FROM public.caredesk_schema_migrations ORDER BY name');
    expect(journal.rows).toEqual(ledgerRows([catalog.baseline, ...catalog.migrations.slice(3)])
      .sort((a, b) => a.name.localeCompare(b.name)));
    expect(journal.rows.some((row) => SUPERSEDED_MIGRATIONS.includes(row.name))).toBe(false);
    expect((await db.query("SELECT extname FROM pg_extension WHERE extname='vector'")).rows).toEqual([]);
    expect((await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='chunks' AND column_name IN ('embedding','embedding_model')")).rows).toEqual([]);
    expect(trace.join('\n')).not.toMatch(/CREATE\s+EXTENSION|USING\s+hnsw|embedding\s+vector\(/i);
    expect(trace[0]).toBe('BEGIN');
    expect(trace[1]).toContain('pg_advisory_xact_lock');
    expect(trace.at(-1)).toBe('COMMIT');

    const user = await db.query<{ id: string }>("INSERT INTO public.users(email,google_id,refresh_token_encrypted) VALUES('synthetic@example.test','synthetic-subject','synthetic-encrypted') RETURNING id");
    const userId = user.rows[0]!.id;
    const source = await db.query<{ id: string }>("INSERT INTO public.sources(user_id,type) VALUES ($1,'drive') RETURNING id", [userId]);
    const item = await db.query<{ id: string }>("INSERT INTO public.items(user_id,source_id,external_id,source_type,title,mime_type,external_link) VALUES ($1,$2,'fixture','drive','Synthetic renewal','text/plain','https://example.test/fixture') RETURNING id", [userId, source.rows[0]!.id]);
    await db.query("INSERT INTO public.chunks(item_id,content,idx) VALUES ($1,'Synthetic premium renewal evidence',0)", [item.rows[0]!.id]);
    expect((await db.query("SELECT content FROM public.chunks WHERE search_vector @@ websearch_to_tsquery('simple','renewal')")).rows)
      .toEqual([{ content: 'Synthetic premium renewal evidence' }]);
    expect((await db.query("SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND NOT relrowsecurity")).rows).toEqual([]);
    await db.exec('GRANT SELECT ON public.users TO authenticated; SET ROLE authenticated');
    expect((await db.query('SELECT id FROM public.users')).rows).toEqual([]);
    await db.exec('RESET ROLE');
  });

  it('repeats a baseline history without reapplying migrations or changing retained data', async () => {
    const db = database();
    await runMigrations(client(db), catalog);
    await db.exec("INSERT INTO public.users(email,google_id,refresh_token_encrypted) VALUES('retained@example.test','retained-subject','synthetic-encrypted')");
    const before = await db.query('SELECT * FROM public.caredesk_schema_migrations ORDER BY name');
    expect(await runMigrations(client(db), catalog)).toEqual({ history: 'full-text-baseline', applied: [] });
    expect((await db.query('SELECT * FROM public.caredesk_schema_migrations ORDER BY name')).rows).toEqual(before.rows);
    expect((await db.query('SELECT google_id FROM public.users')).rows).toEqual([{ google_id: 'retained-subject' }]);
  });

  it('matches the complete legacy application schema, including tenant constraints and permissions', async () => {
    const fresh = database();
    const legacy = database(true);
    for (const db of [fresh, legacy]) await db.exec('CREATE ROLE anon; CREATE ROLE authenticated');
    await runMigrations(client(fresh), catalog);
    await seedLegacyHistory(legacy, 1);
    await legacy.exec("INSERT INTO public.users(email,google_id,refresh_token_encrypted) VALUES('legacy@example.test','legacy-subject','synthetic-encrypted')");
    const upgraded = await runMigrations(client(legacy), catalog);
    expect(upgraded).toEqual({ history: 'legacy', applied: catalog.migrations.slice(1).map((file) => file.name) });
    expect((await legacy.query('SELECT google_id FROM public.users')).rows).toEqual([{ google_id: 'legacy-subject' }]);
    expect((await legacy.query('SELECT name FROM public.caredesk_schema_migrations WHERE name=$1', [BASELINE_NAME])).rows).toEqual([]);
    expect(await publicSchema(fresh)).toEqual(await publicSchema(legacy));
    expect(await runMigrations(client(legacy), catalog)).toEqual({ history: 'legacy', applied: [] });
  });

  it.each([
    "CREATE TABLE public.untracked_document(id integer); INSERT INTO public.untracked_document VALUES(7)",
    "CREATE FUNCTION public.untracked_function() RETURNS integer LANGUAGE sql AS 'SELECT 7'",
    "CREATE TYPE public.untracked_status AS ENUM('retained')",
  ])('refuses to adopt an unjournaled public schema: %s', async (sql) => {
    const db = database();
    await db.exec(sql);
    await expect(runMigrations(client(db), catalog)).rejects.toThrow(/empty public application schema/);
    expect((await db.query("SELECT to_regclass('public.caredesk_schema_migrations') AS ledger,to_regclass('public.users') AS users")).rows)
      .toEqual([{ ledger: null, users: null }]);
    if (sql.includes('untracked_document')) expect((await db.query('SELECT id FROM public.untracked_document')).rows).toEqual([{ id: 7 }]);
  });

  it('rolls back the entire baseline, common migrations and ledger on a later SQL failure', async () => {
    const db = database();
    const broken = structuredClone(catalog);
    const final = broken.migrations.at(-1)!;
    final.sql += '\nCREATE TABLE public.rollback_marker(id integer); SELECT * FROM public.deliberately_missing_test_table;';
    final.sha256 = createHash('sha256').update(final.sql).digest('hex');
    const trace: string[] = [];
    await expect(runMigrations(client(db, trace), broken)).rejects.toThrow(/deliberately_missing_test_table/);
    expect(trace.at(-1)).toBe('ROLLBACK');
    expect((await db.query("SELECT to_regclass('public.users') AS users,to_regclass('public.caredesk_schema_migrations') AS ledger,to_regclass('public.rollback_marker') AS marker")).rows)
      .toEqual([{ users: null, ledger: null, marker: null }]);
    expect((await db.query("SELECT extname FROM pg_extension WHERE extname='vector'")).rows).toEqual([]);
  });

  it('rejects changed checksums for both origins and missing, mixed or gapped histories', () => {
    for (const file of [catalog.baseline, catalog.migrations[0]!]) {
      expect(() => planMigrations(catalog, [{ name: file.name, sha256: 'changed' }])).toThrow(/modified/);
    }
    expect(() => planMigrations(catalog, [{ name: 'unknown.sql', sha256: 'unknown' }])).toThrow(/missing from the checkout/);
    expect(() => planMigrations(catalog, ledgerRows([catalog.baseline, catalog.migrations[0]!]))).toThrow(/mixes/);
    expect(() => planMigrations(catalog, ledgerRows([catalog.migrations[0]!, catalog.migrations[2]!]))).toThrow(/gap/);
    expect(() => planMigrations(catalog, ledgerRows([catalog.baseline, catalog.migrations[4]!]))).toThrow(/gap/);
    expect(() => planMigrations(catalog, ledgerRows([catalog.migrations[3]!]))).toThrow(/gap/);
  });
});
