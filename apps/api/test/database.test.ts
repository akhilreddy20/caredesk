import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const tables = [
  'users', 'family_members', 'sources', 'items', 'extractions',
  'chunks', 'links', 'action_items', 'notifications',
] as const;

let database: PGlite;

async function insertId(sql: string, values: unknown[] = []): Promise<string> {
  const result = await database.query<{ id: string }>(`${sql} RETURNING id`, values);
  const row = result.rows[0];
  if (!row) throw new Error('The test fixture was not created.');
  return row.id;
}

async function createUser(): Promise<string> {
  const subject = randomUUID();
  return insertId(
    'INSERT INTO users (email, google_id, refresh_token_encrypted) VALUES ($1, $2, $3)',
    [`${subject}@example.test`, subject, 'synthetic-encrypted-token'],
  );
}

function createSource(userId: string, type: 'drive' | 'gmail' = 'drive'): Promise<string> {
  return insertId('INSERT INTO sources (user_id, type, config) VALUES ($1, $2, $3)', [userId, type, '{}']);
}

function createItem(userId: string, sourceId: string, externalId = randomUUID(), type: 'drive' | 'gmail' = 'drive'): Promise<string> {
  return insertId(
    `INSERT INTO items (user_id, source_id, external_id, source_type, title, mime_type, external_link)
     VALUES ($1, $2, $3, $4, 'Synthetic document', 'application/pdf', 'https://drive.google.com/file/d/example/view')`,
    [userId, sourceId, externalId, type],
  );
}

function createMember(userId: string): Promise<string> {
  return insertId(
    "INSERT INTO family_members (user_id, name, relation, aliases) VALUES ($1, 'Ramesh', 'father', $2)",
    [userId, ['Ramesh K.', 'K Ramesh', 'रमेश']],
  );
}

async function createGraph() {
  const userId = await createUser();
  const sourceId = await createSource(userId);
  const memberId = await createMember(userId);
  const itemId = await createItem(userId, sourceId);
  const relatedItemId = await createItem(userId, sourceId);
  const extractionId = await insertId(
    "INSERT INTO extractions (user_id, item_id, member_id, doc_type) VALUES ($1, $2, $3, 'health_insurance')",
    [userId, itemId, memberId],
  );
  await insertId("INSERT INTO chunks (item_id, content, idx) VALUES ($1, 'Short synthetic evidence', 0)", [itemId]);
  await insertId(
    "INSERT INTO links (from_item_id, to_item_id, relation, score) VALUES ($1, $2, 'receipt_for', 0.95)",
    [itemId, relatedItemId],
  );
  const actionId = await insertId(
    `INSERT INTO action_items (user_id, member_id, kind, severity, title, detail, evidence_item_ids, dedupe_key)
     VALUES ($1, $2, 'expiring', 'warn', 'Synthetic renewal', 'Synthetic evidence only', $3, $4)`,
    [userId, memberId, [itemId], randomUUID()],
  );
  await insertId(
    "INSERT INTO notifications (user_id, action_item_id, channel) VALUES ($1, $2, 'email')",
    [userId, actionId],
  );
  return { userId, sourceId, memberId, itemId, relatedItemId, extractionId, actionId };
}

beforeAll(async () => {
  database = new PGlite({ extensions: { vector } });
  await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
  const migration = await readFile(new URL('../../../supabase/migrations/0001_caredesk_phase1.sql', import.meta.url), 'utf8');
  // Match the real runner's transaction, including transaction-local search_path.
  await database.exec(`BEGIN;\n${migration}\nCOMMIT;`);
});

beforeEach(async () => {
  await database.exec('TRUNCATE TABLE public.users CASCADE;');
});

afterAll(async () => {
  await database?.close();
});

describe('PostgreSQL tenant and retention boundaries', () => {
  it('rejects items whose source owner or provider differs', async () => {
    const owner = await createUser();
    const otherOwner = await createUser();
    const source = await createSource(owner);
    const otherSource = await createSource(otherOwner);

    await expect(createItem(owner, otherSource)).rejects.toMatchObject({ code: '23503' });
    await expect(createItem(owner, source, randomUUID(), 'gmail')).rejects.toMatchObject({ code: '23503' });
    await expect(createItem(owner, source)).resolves.toEqual(expect.any(String));
  });

  it('deduplicates external IDs within one owner and provider, while allowing other providers and owners', async () => {
    const owner = await createUser();
    const otherOwner = await createUser();
    const drive = await createSource(owner);
    const gmail = await createSource(owner, 'gmail');
    const otherDrive = await createSource(otherOwner);

    await createItem(owner, drive, 'same-provider-id');
    await expect(createItem(owner, drive, 'same-provider-id')).rejects.toMatchObject({ code: '23505' });
    await expect(createItem(owner, gmail, 'same-provider-id', 'gmail')).resolves.toEqual(expect.any(String));
    await expect(createItem(otherOwner, otherDrive, 'same-provider-id')).resolves.toEqual(expect.any(String));
  });

  it('rejects cross-account extraction and member assignments', async () => {
    const graph = await createGraph();
    const otherOwner = await createUser();
    const otherMember = await createMember(otherOwner);

    await expect(database.query(
      "INSERT INTO extractions (user_id, item_id, doc_type) VALUES ($1, $2, 'health_insurance')",
      [otherOwner, graph.itemId],
    )).rejects.toMatchObject({ code: '23503' });
    await expect(database.query(
      "INSERT INTO extractions (user_id, item_id, member_id, doc_type) VALUES ($1, $2, $3, 'health_insurance')",
      [graph.userId, graph.itemId, otherMember],
    )).rejects.toMatchObject({ code: '23503' });
    await expect(database.query(
      'UPDATE action_items SET member_id = $1 WHERE id = $2', [otherMember, graph.actionId],
    )).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects cross-account links, action evidence and notifications', async () => {
    const graph = await createGraph();
    const other = await createGraph();

    await expect(database.query(
      "INSERT INTO links (from_item_id, to_item_id, relation, score) VALUES ($1, $2, 'duplicate_of', 0.9)",
      [graph.itemId, other.itemId],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(database.query(
      'UPDATE action_items SET evidence_item_ids = $1 WHERE id = $2', [[other.itemId], graph.actionId],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(database.query(
      "INSERT INTO notifications (user_id, action_item_id, channel) VALUES ($1, $2, 'email')",
      [other.userId, graph.actionId],
    )).rejects.toMatchObject({ code: '23503' });
  });

  it('deleting a member clears only assignments while retaining the owner and evidence', async () => {
    const graph = await createGraph();
    await database.query('DELETE FROM family_members WHERE id = $1', [graph.memberId]);

    const extraction = await database.query<{ member_id: string | null; user_id: string; item_id: string }>(
      'SELECT member_id, user_id, item_id FROM extractions WHERE id = $1', [graph.extractionId],
    );
    expect(extraction.rows).toEqual([{ member_id: null, user_id: graph.userId, item_id: graph.itemId }]);
    const action = await database.query<{ member_id: string | null; user_id: string; evidence_item_ids: string[] }>(
      'SELECT member_id, user_id, evidence_item_ids FROM action_items WHERE id = $1', [graph.actionId],
    );
    expect(action.rows).toEqual([{ member_id: null, user_id: graph.userId, evidence_item_ids: [graph.itemId] }]);
  });

  it('deleting an owner cascades every owned entity without deleting another account', async () => {
    const graph = await createGraph();
    const survivor = await createGraph();
    await database.query('DELETE FROM users WHERE id = $1', [graph.userId]);

    for (const table of tables) {
      const expected = table === 'items' ? 2 : 1;
      const result = await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM public.${table}`);
      expect(result.rows[0]?.count, table).toBe(expected);
    }
    const users = await database.query<{ id: string }>('SELECT id FROM users');
    expect(users.rows).toEqual([{ id: survivor.userId }]);
    await database.query('DELETE FROM users WHERE id = $1', [survivor.userId]);
    for (const table of tables) {
      const result = await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM public.${table}`);
      expect(result.rows[0]?.count, table).toBe(0);
    }
  });

  it('denies browser database roles, including after an accidental SELECT grant', async () => {
    await createGraph();
    const qualifiedTables = tables.map((table) => `public.${table}`).join(', ');

    for (const role of ['anon', 'authenticated'] as const) {
      try {
        await database.exec(`SET ROLE ${role}`);
        for (const table of tables) {
          await expect(database.query(`SELECT * FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
        }
      } finally {
        await database.exec('RESET ROLE');
      }

      await database.exec(`GRANT SELECT ON ${qualifiedTables} TO ${role}`);
      try {
        await database.exec(`SET ROLE ${role}`);
        for (const table of tables) {
          const result = await database.query(`SELECT * FROM public.${table}`);
          expect(result.rows, `${role}.${table}`).toEqual([]);
        }
      } finally {
        await database.exec('RESET ROLE');
        await database.exec(`REVOKE SELECT ON ${qualifiedTables} FROM ${role}`);
      }
    }
  });

  it('enforces 1024-dimensional embeddings, a usable HNSW index, and short chunk retention', async () => {
    const owner = await createUser();
    const source = await createSource(owner);
    const item = await createItem(owner, source);
    const embedding = [1, ...Array<number>(1023).fill(0)];
    await database.query(
      "INSERT INTO chunks (item_id, content, embedding, idx) VALUES ($1, 'Short evidence', $2, 0)",
      [item, JSON.stringify(embedding)],
    );
    await expect(database.query(
      "INSERT INTO chunks (item_id, content, embedding, idx) VALUES ($1, 'Invalid embedding', $2, 1)",
      [item, JSON.stringify(embedding.slice(0, 1023))],
    )).rejects.toThrow(/1024|dimensions/);
    await expect(database.query(
      'INSERT INTO chunks (item_id, content, idx) VALUES ($1, $2, 2)', [item, 'x'.repeat(2001)],
    )).rejects.toMatchObject({ code: '23514' });
    const indexes = await database.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'chunks_embedding_hnsw_idx'",
    );
    expect(indexes.rows[0]?.indexdef).toMatch(/USING hnsw .*vector_cosine_ops/);
    const nearest = await database.query<{ idx: number }>(
      'SELECT idx FROM chunks ORDER BY embedding OPERATOR(extensions.<=>) $1::extensions.vector LIMIT 1',
      [JSON.stringify(embedding)],
    );
    expect(nearest.rows).toEqual([{ idx: 0 }]);
  });
});
