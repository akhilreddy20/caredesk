import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import type { ExtractionOutput } from '@caredesk/shared';
import type { DatabaseService } from '../common/database.service';
import { CorrectionsService, type CorrectionContext } from './corrections.service';
import { applyLearnedRules, type LearnedRuleDraft } from './rule-engine';

describe('local correction rule persistence and tenant boundaries', () => {
  let database: PGlite;
  let adapter: DatabaseService;
  let service: CorrectionsService;
  let context: CorrectionContext;
  let outsider: string;
  const draft: LearnedRuleDraft = { scopeType: 'provider', scopeKey: 'synthetic assurance', field: 'expiry_date',
    label: 'Protection checkpoint', page: null, line: null };
  const empty: ExtractionOutput = { doc_type: 'health_insurance', person_name: null, provider: 'Synthetic Assurance',
    reference_last4: null, amount: null, issue_date: null, expiry_date: null, due_date: null, covered_persons: [],
    vehicle_reg: null, summary: 'Health insurance document.', confidence: 0.5, evidence: [] };
  async function account() {
    const id = randomUUID();
    await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1::uuid,$2,$1::text,$3)', [id, `${id}@example.test`, 'synthetic-ciphertext']);
    return id;
  }
  async function item(userId: string) {
    const itemId = randomUUID();
    const selected = await database.query<{ id: string }>("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive') ON CONFLICT(user_id,type) DO UPDATE SET type=EXCLUDED.type RETURNING id", [randomUUID(), userId]);
    const sourceId = selected.rows[0]!.id;
    await database.query(`INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,external_link,content_version,processed_version,status)
      VALUES($1::uuid,$2,$3,$1::text,'drive','Synthetic policy','application/pdf','https://drive.google.com/file/d/synthetic/view','v1','v1','needs_review')`, [itemId, userId, sourceId]);
    return itemId;
  }
  async function teach(templates = [draft], ctx = context) {
    return adapter.withTransaction((client) => service.commitLearning(client, ctx, templates));
  }

  beforeAll(async () => {
    database = new PGlite({ extensions: { vector } });
    await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
    for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql',
      '0004_local_first_privacy.sql', '0005_local_correction_rules.sql']) {
      await database.exec(`BEGIN;\n${await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8')}\nCOMMIT;`);
    }
    adapter = {
      async query(sql: string, values: unknown[] = []) {
        const result = await database.query(sql, values);
        return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
      },
      async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
        return database.transaction((transaction) => work({
          async query(sql: string, values: unknown[] = []) {
            const result = await transaction.query(sql, values);
            return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
          },
        } as unknown as PoolClient));
      },
    } as unknown as DatabaseService;
    service = new CorrectionsService(adapter);
  });
  beforeEach(async () => {
    await database.exec('DELETE FROM users;');
    const userId = await account();
    outsider = await account();
    context = { userId, itemId: await item(userId), contentVersion: 'v1', correctionVersion: 0 };
  });
  afterAll(async () => { await database?.close(); });

  it('stores only a source-label rule and audits one independent observation per document revision', async () => {
    await teach(); await teach();
    const [rule] = (await service.list(context.userId)).rules;
    expect(rule).toMatchObject({ field: 'expiry_date', label: 'Protection checkpoint', supportCount: 1 });
    expect((await service.audit(context.userId)).entries.map((entry) => entry.event)).toEqual(['created']);
    for (let index = 0; index < 4; index++) await teach([draft], { ...context, itemId: await item(context.userId) });
    expect((await service.list(context.userId)).rules[0]?.supportCount).toBe(5);
    expect((await service.audit(context.userId)).entries.filter((entry) => entry.event === 'reinforced')).toHaveLength(4);
    const saved = await database.query('SELECT * FROM correction_rules');
    expect(JSON.stringify(saved.rows)).not.toContain('correctedValue');
    expect(applyLearnedRules('Protection checkpoint: 14/12/2029', await service.forExtraction(context.userId), { provider: 'Synthetic Assurance' }).patch.expiry_date).toBe('2029-12-14');
  });

  it('verifies an explicit new label using retained source chunks before learning', async () => {
    await database.query("INSERT INTO chunks(item_id,content,idx,origin) VALUES($1,'Protection checkpoint: 14/12/2029',0,'source')", [context.itemId]);
    const learned = await service.prepareLearning(context, empty, { expiry_date: '2029-12-14' },
      [{ field: 'expiry_date', label: 'Protection checkpoint' }], 'Synthetic Assurance', null);
    expect(learned).toEqual([draft]);
    await expect(service.prepareLearning(context, empty, { expiry_date: '2030-12-14' },
      [{ field: 'expiry_date', label: 'Protection checkpoint' }], 'Synthetic Assurance', null)).rejects.toMatchObject({ status: 400 });
    await expect(service.prepareLearning(context, empty, {}, [{ field: 'expiry_date', label: 'Protection checkpoint' }], 'Synthetic Assurance', null)).rejects.toMatchObject({ status: 400 });
  });

  it('automatically learns only when original labelled evidence supports the correction', async () => {
    const previous = { ...empty, evidence: [{ field: 'expiry_date' as const, quote: 'Protection checkpoint: 14/12/2029', page: 2, line: 5 }] };
    const learned = await service.prepareLearning(context, previous, { expiry_date: '2029-12-14' }, undefined, 'Synthetic Assurance', null);
    expect(learned).toEqual([{ ...draft, page: 2, line: 5 }]);
    expect(await service.prepareLearning(context, previous, { expiry_date: '2030-12-14' }, undefined, 'Synthetic Assurance', null)).toEqual([]);
    const corrected = { ...previous, evidence: [{ field: 'expiry_date' as const, quote: 'User correction: expiry_date=2029-12-14' }] };
    expect(await service.prepareLearning(context, corrected, { expiry_date: '2029-12-14' }, undefined, 'Synthetic Assurance', null)).toEqual([]);
  });

  it('does not let a located quote hide a conflicting second source value', async () => {
    await database.query("INSERT INTO chunks(item_id,content,idx,origin) VALUES($1,'Protection checkpoint: 14/12/2029\nProtection checkpoint: 15/12/2029',0,'source')", [context.itemId]);
    const previous = { ...empty, evidence: [{ field: 'expiry_date' as const, quote: 'Protection checkpoint: 14/12/2029', page: 2, line: 5 }] };
    await expect(service.prepareLearning(context, previous, { expiry_date: '2029-12-14' }, [{ field: 'expiry_date', label: 'Protection checkpoint', page: 2, line: 5 }], 'Synthetic Assurance', null)).rejects.toMatchObject({ status: 400 });
  });

  it('isolates rules and audit history by owner and rejects foreign deletions', async () => {
    await teach();
    const rule = (await service.list(context.userId)).rules[0]!;
    expect((await service.list(outsider)).rules).toEqual([]);
    expect((await service.audit(outsider)).entries).toEqual([]);
    await expect(service.delete(outsider, rule.id)).rejects.toMatchObject({ status: 404 });
    expect((await service.list(context.userId)).rules).toHaveLength(1);
    await expect(adapter.withTransaction((client) => service.recordApplications(client, { ...context, userId: outsider }, [rule.id]))).rejects.toMatchObject({ status: 409 });
  });

  it('audits successful applications once per extraction revision', async () => {
    await teach(); const rule = (await service.list(context.userId)).rules[0]!;
    for (let index = 0; index < 2; index++) await adapter.withTransaction((client) => service.recordApplications(client, context, [rule.id, rule.id]));
    expect((await service.audit(context.userId)).entries.filter((entry) => entry.event === 'applied')).toHaveLength(1);
    await adapter.withTransaction((client) => service.recordApplications(client, { ...context, correctionVersion: 1 }, [rule.id]));
    expect((await service.audit(context.userId)).entries.filter((entry) => entry.event === 'applied')).toHaveLength(2);
  });

  it('deletion removes the usable rule, preserves its lifecycle audit and stops cached-rule commits', async () => {
    await teach(); const rule = (await service.list(context.userId)).rules[0]!;
    await service.delete(context.userId, rule.id);
    expect((await service.list(context.userId)).rules).toEqual([]);
    expect((await service.audit(context.userId)).entries.map((entry) => entry.event).sort()).toEqual(['created', 'deleted']);
    expect((await service.audit(context.userId)).entries.every((entry) => entry.ruleId === null)).toBe(true);
    await expect(adapter.withTransaction((client) => service.recordApplications(client, context, [rule.id]))).rejects.toMatchObject({ status: 409 });
  });

  it('rolls rule and audit writes back with a failed correction transaction', async () => {
    await expect(adapter.withTransaction(async (client) => { await service.commitLearning(client, context, [draft]); throw new Error('Synthetic failed save'); })).rejects.toThrow('Synthetic');
    expect((await service.list(context.userId)).rules).toEqual([]);
    expect((await service.audit(context.userId)).entries).toEqual([]);
  });

  it('enforces tenant foreign keys and denies browser roles', async () => {
    await teach(); const rule = (await service.list(context.userId)).rules[0]!;
    await expect(database.query(`INSERT INTO correction_rule_audit(user_id,rule_id,origin_rule_id,item_id,event,field,scope_type,scope_key,label)
      VALUES($1,$2,$2,$3,'applied','expiry_date','provider','synthetic assurance','Protection checkpoint')`, [outsider, rule.id, context.itemId])).rejects.toThrow();
    for (const role of ['anon', 'authenticated']) {
      await database.exec(`SET ROLE ${role};`);
      try { await expect(database.query('SELECT * FROM correction_rules')).rejects.toThrow(/permission denied/); }
      finally { await database.exec('RESET ROLE;'); }
    }
  });

  it('deleting a source retains rule history, and deleting the account removes both', async () => {
    await teach();
    await database.query('DELETE FROM items WHERE id=$1', [context.itemId]);
    expect((await service.audit(context.userId)).entries[0]?.itemId).toBeNull();
    await database.query('DELETE FROM users WHERE id=$1', [context.userId]);
    expect((await database.query('SELECT * FROM correction_rules')).rows).toEqual([]);
    expect((await database.query('SELECT * FROM correction_rule_audit')).rows).toEqual([]);
  });
});
