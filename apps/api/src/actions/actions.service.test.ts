import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtractionOutput } from '@caredesk/shared';
import type { DatabaseService } from '../common/database.service';
import type { JsonLlmRequest, JsonLlmService } from '../extraction/json-llm.service';
import { ActionsService } from './actions.service';

let database: PGlite;
let service: ActionsService;
const generate = vi.fn(async <T>(request: JsonLlmRequest<T>): Promise<T> => request.schema.parse((JSON.parse(request.text) as { templates: unknown }).templates));

async function insertId(sql: string, values: unknown[] = []): Promise<string> {
  const result = await database.query<{ id: string }>(`${sql} RETURNING id`, values);
  return result.rows[0]!.id;
}
function fields(expiry = '2026-12-12'): ExtractionOutput {
  return {
    doc_type: 'health_insurance', person_name: 'Ramesh', provider: 'Suraksha', reference_last4: '4321',
    amount: { value: 18420, currency: 'INR' }, issue_date: '2026-01-01', expiry_date: expiry, due_date: null,
    covered_persons: [], vehicle_reg: null, summary: 'Suraksha HealthPlus policy.', confidence: 0.95,
    evidence: [{ field: 'expiry_date', quote: `Expiry: ${expiry}` }, { field: 'issue_date', quote: 'Issued: 01/01/2026' }],
  };
}
async function graph() {
  const seed = randomUUID();
  const userId = await insertId('INSERT INTO users(email,google_id,refresh_token_encrypted) VALUES($1,$2,$3)', [`${seed}@example.test`, seed, 'synthetic-encrypted-token']);
  const memberId = await insertId("INSERT INTO family_members(user_id,name,relation,date_of_birth) VALUES($1,'Ramesh','father','1967-03-04')", [userId]);
  const sourceId = await insertId("INSERT INTO sources(user_id,type,config,last_inventory_at) VALUES($1,'drive','{}',now())", [userId]);
  const itemId = await insertId(
    `INSERT INTO items(user_id,source_id,external_id,source_type,title,mime_type,external_link,status,content_version,processed_version)
     VALUES($1,$2,$3,'drive','Synthetic policy','application/pdf','https://drive.google.com/file/d/synthetic/view','done','one','one')`,
    [userId, sourceId, randomUUID()],
  );
  await database.query(
    `INSERT INTO extractions(user_id,item_id,member_id,doc_type,fields,confidence,issue_date,expiry_date)
     VALUES($1,$2,$3,'health_insurance',$4,.95,'2026-01-01','2026-12-12')`,
    [userId, itemId, memberId, JSON.stringify(fields())],
  );
  return { userId, memberId, sourceId, itemId };
}

beforeAll(async () => {
  database = new PGlite({ extensions: { vector } });
  await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
  for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql']) {
    const sql = await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
    await database.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  }
});
beforeEach(async () => {
  await database.exec('TRUNCATE users CASCADE');
  generate.mockClear();
  generate.mockImplementation(async <T>(request: JsonLlmRequest<T>): Promise<T> => request.schema.parse((JSON.parse(request.text) as { templates: unknown }).templates));
  const adapter = {
    query: (sql: string, values: unknown[] = []) => database.query(sql, values),
    withTransaction: <T>(operation: (client: PoolClient) => Promise<T>) => database.transaction((transaction) => operation({
      query: (sql: string, values: unknown[] = []) => transaction.query(sql, values),
    } as unknown as PoolClient)),
  };
  service = new ActionsService(adapter as unknown as DatabaseService, { generate } as unknown as JsonLlmService);
});
afterAll(async () => { await database?.close(); });

describe('action persistence, cached wording and user status', () => {
  it('deduplicates repeated syncs and reuses generated bilingual wording without a second model call', async () => {
    const { userId } = await graph();
    await Promise.all([service.rebuild(userId, '2026-11-21'), service.rebuild(userId, '2026-11-21')]);
    const result = await service.list(userId);
    expect(result.total).toBe(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.actions[0]).toMatchObject({ kind: 'expiring', severity: 'warn', translationStatus: 'generated' });
    const hindi = await service.list(userId, { language: 'hi' });
    expect(hindi.actions[0]?.title).toBe(result.actions[0]?.translations.hi.title);
    expect(hindi.actions[0]?.detail).toContain('12/12/2026');
  });

  it('preserves handled and snoozed choices when a warning becomes critical', async () => {
    const { userId } = await graph();
    await service.rebuild(userId, '2026-11-21');
    const action = (await service.list(userId)).actions[0]!;
    await service.update(userId, action.id, { status: 'handled' });
    await service.rebuild(userId, '2026-12-05');
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await service.list(userId)).total).toBe(0);
    expect((await service.list(userId, { status: 'handled' })).actions[0]).toMatchObject({ id: action.id, severity: 'critical', status: 'handled' });
    const snoozed = await service.update(userId, action.id, { status: 'snoozed' });
    expect(snoozed.handledAt).toBeNull();
    expect(Date.parse(snoozed.snoozedUntil!) - Date.now()).toBeGreaterThan(6.99 * 86_400_000);
    await service.rebuild(userId, '2026-12-06');
    expect((await service.list(userId, { status: 'snoozed' })).actions[0]?.id).toBe(action.id);
    await database.query("UPDATE action_items SET snoozed_until=now()-interval '1 second' WHERE id=$1", [action.id]);
    expect((await service.list(userId)).actions[0]).toMatchObject({ id: action.id, status: 'open', snoozedUntil: null });
  });

  it('resolves obsolete facts separately from a user-handled decision and reopens a returned gap', async () => {
    const { userId, itemId } = await graph();
    await database.query("UPDATE items SET status='failed' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    const gap = (await service.list(userId)).actions[0]!;
    expect(gap.kind).toBe('missing');
    await service.update(userId, gap.id, { status: 'handled' });
    await database.query("UPDATE items SET status='done' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    const resolved = await database.query<{ status: string; resolved_at: Date | null }>('SELECT status,resolved_at FROM action_items WHERE id=$1', [gap.id]);
    expect(resolved.rows[0]?.status).toBe('handled');
    expect(resolved.rows[0]?.resolved_at).not.toBeNull();
    await database.query("UPDATE items SET status='failed' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).actions[0]).toMatchObject({ id: gap.id, status: 'open', handledAt: null, resolvedAt: null });
  });

  it('does not generate gaps or resolve existing alerts while another item is still processing', async () => {
    const { userId, itemId } = await graph();
    await service.rebuild(userId, '2026-11-21');
    const existing = (await service.list(userId)).actions[0]!;
    await database.query("UPDATE items SET status='processing',content_version='two' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).actions.map((action) => action.id)).toEqual([existing.id]);
    await database.query("UPDATE items SET status='failed' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).actions.map((action) => action.kind)).toEqual(['missing']);
  });

  it('keeps rule results when translation fails, then retries pending translations', async () => {
    const { userId } = await graph();
    generate.mockRejectedValueOnce(new Error('Synthetic provider failure, never returned to the user'));
    await service.rebuild(userId, '2026-11-21');
    const fallback = (await service.list(userId, { language: 'hi' })).actions[0]!;
    expect(fallback.translationStatus).toBe('pending');
    expect(fallback.title).toMatch(/[\u0900-\u097f]/);
    expect(fallback.detail).not.toContain('provider failure');
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).actions[0]?.translationStatus).toBe('generated');
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('defers gaps and resolutions until every selected source has a successful complete inventory', async () => {
    const { userId, sourceId, itemId } = await graph();
    await database.query('UPDATE sources SET last_inventory_at=NULL WHERE id=$1', [sourceId]);
    await database.query("UPDATE items SET status='failed' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).total).toBe(0);
    await database.query("UPDATE sources SET last_inventory_at=now(),sync_error='Inventory unavailable.' WHERE id=$1", [sourceId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).total).toBe(0);
    await database.query('UPDATE sources SET sync_error=NULL WHERE id=$1', [sourceId]);
    await service.rebuild(userId, '2026-11-21');
    const gap = (await service.list(userId)).actions[0]!;
    expect(gap.kind).toBe('missing');
    await database.query("UPDATE sources SET sync_error='Inventory refresh in progress.' WHERE id=$1", [sourceId]);
    await database.query("UPDATE items SET status='done' WHERE id=$1", [itemId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).actions.some((action) => action.id === gap.id)).toBe(true);
    await database.query('UPDATE sources SET sync_error=NULL WHERE id=$1', [sourceId]);
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).actions.some((action) => action.id === gap.id)).toBe(false);
  });

  it('rejects generated prose that changes a date placeholder and uses the safe templates', async () => {
    const { userId } = await graph();
    generate.mockImplementationOnce(async <T>(request: JsonLlmRequest<T>): Promise<T> => {
      const templates = (JSON.parse(request.text) as { templates: { en: { detail: string } } }).templates;
      templates.en.detail = 'Your policy expires on 01/01/2099.';
      return templates as T;
    });
    await service.rebuild(userId, '2026-11-21');
    const result = (await service.list(userId)).actions[0]!;
    expect(result.translationStatus).toBe('pending');
    expect(result.detail).toContain('12/12/2026');
    expect(result.detail).not.toContain('2099');
  });

  it('discards an obsolete snapshot when a correction finishes during translation', async () => {
    const { userId, itemId } = await graph();
    generate.mockImplementationOnce(async <T>(request: JsonLlmRequest<T>): Promise<T> => {
      await database.query('UPDATE extractions SET fields=$2,expiry_date=$3 WHERE item_id=$1', [itemId, JSON.stringify(fields('2028-01-01')), '2028-01-01']);
      return request.schema.parse((JSON.parse(request.text) as { templates: unknown }).templates);
    });
    await service.rebuild(userId, '2026-11-21');
    expect((await service.list(userId)).total).toBe(0);
  });

  it('scopes lists and updates to their owner, validates snooze boundaries, and applies member/kind/severity filters', async () => {
    const owner = await graph();
    const other = await graph();
    await service.rebuild(owner.userId, '2026-11-21');
    await service.rebuild(other.userId, '2026-11-21');
    const action = (await service.list(owner.userId)).actions[0]!;
    await expect(service.update(other.userId, action.id, { status: 'handled' })).rejects.toMatchObject({ status: 404 });
    await expect(service.update(owner.userId, action.id, { status: 'snoozed', snoozedUntil: '2020-01-01T00:00:00Z' })).rejects.toMatchObject({ status: 400 });
    await expect(service.update(owner.userId, action.id, { status: 'snoozed', snoozedUntil: new Date(Date.now() + 31 * 86_400_000).toISOString() })).rejects.toMatchObject({ status: 400 });
    await expect(service.update(owner.userId, action.id, { status: 'handled', snoozedUntil: new Date().toISOString() })).rejects.toMatchObject({ status: 400 });
    expect((await service.list(owner.userId, { memberId: owner.memberId, kind: 'expiring', severity: 'warn', page: 1, pageSize: 1 })).total).toBe(1);
    expect((await service.list(owner.userId, { memberId: other.memberId })).total).toBe(0);
    expect((await service.list(owner.userId, { severity: 'critical' })).total).toBe(0);
    expect((await service.list(owner.userId, { page: 2, pageSize: 1 }))).toMatchObject({ actions: [], total: 1 });
  });
});
