import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../common/database.service';
import { processingJobId, type ProcessingJob, type QueueService } from '../common/queue.service';
import { RecoveryService } from './recovery.service';

describe('durable processing request recovery', () => {
  let database: PGlite;
  let service: RecoveryService;
  let owner: string;
  let source: string;
  let beforeTransaction: (() => Promise<void>) | undefined;
  const jobs = new Map<string, ProcessingJob>();
  const isReady = vi.fn<() => Promise<boolean>>();
  const enqueue = vi.fn<(job: ProcessingJob) => Promise<string>>();
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    const result = await database.query(sql, values);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  });

  beforeAll(async () => {
    database = new PGlite({ extensions: { vector } });
    for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql']) {
      const migration = await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
      await database.exec(`BEGIN;\n${migration}\nCOMMIT;`);
    }
    const adapter = {
      query,
      async withTransaction<T>(work: (client: { query: typeof query }) => Promise<T>): Promise<T> {
        if (beforeTransaction) {
          const hook = beforeTransaction; beforeTransaction = undefined;
          await hook();
        }
        return database.transaction(async (transaction) => work({
          query: (async (sql: string, values: unknown[] = []) => {
            const result = await transaction.query(sql, values);
            return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
          }) as typeof query,
        }));
      },
    };
    service = new RecoveryService(adapter as unknown as DatabaseService, { isReady, enqueue } as unknown as QueueService);
  });
  afterAll(async () => { await database?.close(); });
  beforeEach(async () => {
    await database.exec('DELETE FROM users');
    owner = randomUUID(); source = randomUUID(); beforeTransaction = undefined; jobs.clear(); query.mockClear();
    isReady.mockReset().mockResolvedValue(true);
    enqueue.mockReset().mockImplementation(async (job) => {
      const id = processingJobId(job);
      // BullMQ queue.add uses this same deterministic key to deduplicate existing jobs.
      if (!jobs.has(id)) jobs.set(id, job);
      return id;
    });
    await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1,$2,$3,$4)',
      [owner, `${owner}@example.test`, owner, 'synthetic']);
    await database.query("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive')", [source, owner]);
  });

  async function addItem(options: { requested?: string | null; current?: string; processed?: string | null; status?: string; inScope?: boolean; queued?: string | null; created?: string } = {}) {
    const id = randomUUID();
    await database.query(
      `INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,external_link,
         content_version,requested_version,processed_version,status,in_scope,queued_version,created_at,email_excerpt)
       VALUES($1::uuid,$2,$3,$1::text,'drive','synthetic-private-title','application/pdf','https://drive.google.com/file/d/synthetic/view',
         $4,$5,$6,$7,$8,$9,$10,'synthetic-private-body-not-for-redis')`,
      [id, owner, source, options.current ?? 'v2', Object.hasOwn(options, 'requested') ? options.requested : 'v2',
        options.processed ?? null, options.status ?? 'pending', options.inScope ?? true, options.queued ?? null, options.created ?? '2026-11-21T10:00:00.000Z'],
    );
    return id;
  }

  it('recovers only requested current pending/processing items and queues identifiers only', async () => {
    const pending = await addItem();
    const active = await addItem({ status: 'processing', queued: 'v2' });
    await addItem({ requested: null }); // Preview-only items were never requested for processing.
    await addItem({ requested: 'v1' }); // Source changed after its processing request.
    await addItem({ status: 'failed' }); // Terminal failures need an explicit sync retry.
    await addItem({ status: 'done', processed: 'v2' });
    await addItem({ status: 'processing', processed: 'v2' });
    await addItem({ inScope: false });
    expect(await service.recoverRequested()).toBe(2);
    expect([...jobs.values()].map((job) => job.itemId).sort()).toEqual([pending, active].sort());
    for (const job of jobs.values()) {
      expect(Object.keys(job).sort()).toEqual(['itemId', 'userId', 'version']);
      expect(job).toMatchObject({ userId: owner, version: 'v2' });
    }
    expect(JSON.stringify([...jobs.values()])).not.toContain('synthetic-private');
    const marked = await database.query<{ queued_version: string }>('SELECT queued_version FROM items WHERE id=ANY($1::uuid[])', [[pending, active]]);
    expect(marked.rows.every((row) => row.queued_version === 'v2')).toBe(true);
  });

  it('uses identical deterministic job IDs during concurrent recovery or existing active work', async () => {
    const id = await addItem({ status: 'processing', queued: 'v2' });
    const alreadyActive = { itemId: id, userId: owner, version: 'v2' };
    jobs.set(processingJobId(alreadyActive), alreadyActive);
    await Promise.all([service.recoverRequested(), service.recoverRequested()]);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(jobs.size).toBe(1);
    expect([...jobs.keys()]).toEqual([processingJobId(alreadyActive)]);
  });

  it('does no database work while the bounded producer reports Redis unavailable', async () => {
    await addItem(); isReady.mockResolvedValue(false);
    expect(await service.recoverRequested()).toBe(0);
    expect(query).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('leaves queue delivery failures pending and retries them on a later pass', async () => {
    const id = await addItem();
    enqueue.mockRejectedValueOnce(new Error('Synthetic unavailable producer'));
    expect(await service.recoverRequested()).toBe(0);
    const current = await database.query<{ status: string; queued_version: string | null }>('SELECT status,queued_version FROM items WHERE id=$1', [id]);
    expect(current.rows[0]).toEqual({ status: 'pending', queued_version: null });
    expect(await service.recoverRequested()).toBe(1);
    expect(jobs.size).toBe(1);
  });

  it('clears a recovered delivery warning only for pending items', async () => {
    const pending = await addItem();
    const active = await addItem({ status: 'processing' });
    const retryingModel = await addItem();
    await database.query("UPDATE items SET failure_reason='Waiting for Redis; automatic recovery will retry delivery.' WHERE id=ANY($1::uuid[])", [[pending, active]]);
    await database.query("UPDATE items SET failure_reason='Extraction failed; retrying the model.' WHERE id=$1", [retryingModel]);
    expect(await service.recoverRequested()).toBe(3);
    const result = await database.query<{ id: string; failure_reason: string | null }>('SELECT id,failure_reason FROM items WHERE user_id=$1', [owner]);
    const reasons = new Map(result.rows.map((row) => [row.id, row.failure_reason]));
    expect(reasons.get(pending)).toBeNull();
    expect(reasons.get(active)).toContain('Waiting for Redis');
    expect(reasons.get(retryingModel)).toBe('Extraction failed; retrying the model.');
  });

  it('rechecks the current revision under lock after discovery', async () => {
    const id = await addItem();
    beforeTransaction = async () => {
      await database.query("UPDATE items SET content_version='v3',requested_version='v3' WHERE id=$1", [id]);
    };
    expect(await service.recoverRequested()).toBe(0);
    const current = await database.query<{ content_version: string; queued_version: string | null }>('SELECT content_version,queued_version FROM items WHERE id=$1', [id]);
    expect(current.rows[0]).toEqual({ content_version: 'v3', queued_version: null });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('does not recreate a terminally failed job that failed after discovery', async () => {
    const id = await addItem({ status: 'processing' });
    beforeTransaction = async () => {
      await database.query("UPDATE items SET status='failed',failure_reason='Synthetic terminal processing failure' WHERE id=$1", [id]);
    };
    expect(await service.recoverRequested()).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
    expect(jobs.size).toBe(0);
    const current = await database.query<{ status: string; queued_version: string | null }>('SELECT status,queued_version FROM items WHERE id=$1', [id]);
    expect(current.rows[0]).toEqual({ status: 'failed', queued_version: null });
  });

  it('bounds a pass at 200 and dispatches the oldest requested records first', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 202; index += 1) {
      ids.push(await addItem({ created: new Date(Date.UTC(2026, 10, 21, 0, 0, index)).toISOString() }));
    }
    expect(await service.recoverRequested()).toBe(200);
    expect(enqueue.mock.calls.map(([job]) => job.itemId)).toEqual(ids.slice(0, 200));
  });
});
