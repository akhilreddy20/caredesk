import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector as vectorExtension } from '@electric-sql/pglite/vector';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../common/database.service';
import { literalExcerpt, SearchService } from './search.service';
import { SearchController } from './search.controller';

const chunk = {
  chunk_id: '10000000-0000-4000-8000-000000000001', item_id: '10000000-0000-4000-8000-000000000002', title: 'Health policy',
  external_link: 'https://drive.google.com/file/d/synthetic-policy/view',
  content: 'Policy expiry date: 15/12/2026. Premium: ₹18,420.', origin: 'source' as const, score: 0.03,
};
function harness(rows: Array<Omit<typeof chunk, 'origin'> & { origin: 'source' | 'extraction' | 'correction' }> = [chunk]) {
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows }));
  const service = new SearchService({ query } as unknown as DatabaseService);
  return { query, service };
}

describe('local keyword search and literal evidence excerpts', () => {
  it('returns only source excerpts with provenance and links', async () => {
    const { service } = harness();
    const result = await service.ask('owner', 'expiry');
    expect(result).toMatchObject({ answer: chunk.content, retrievalMode: 'lexical', answerMode: 'excerpts', sources: [{
      itemId: chunk.item_id, externalLink: chunk.external_link, quote: chunk.content, origin: 'source',
    }] });
    expect(result).not.toHaveProperty('degradedReason');
  });
  it('makes no external requests, even when matches exist', async () => {
    const { service } = harness();
    const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network disabled'));
    try {
      await service.ask('owner', 'expiry');
      expect(outbound).not.toHaveBeenCalled();
    } finally { outbound.mockRestore(); }
  });
  it('returns not-found when no literal matches were retrieved', async () => {
    const { service } = harness([]);
    await expect(service.ask('owner', 'expiry')).resolves.toMatchObject({ answer: "I couldn't find that", sources: [], answerMode: 'excerpts' });
  });
  it('masks sensitive query identifiers before database lookup and redacts displayed snippets', async () => {
    const { service, query } = harness([{ ...chunk, content: 'Policy SH-987654321. PAN ABCDE1234F.' }]);
    const result = await service.ask('owner', 'PAN ABCDE1234F and policy SH-987654321');
    const serialized = JSON.stringify([query.mock.calls, result]);
    expect(serialized).not.toContain('ABCDE1234F');
    expect(serialized).not.toContain('SH-987654321');
    expect(query.mock.calls[0]?.[0]).not.toContain('<=>');
  });
  it('keeps human-correction provenance visible', async () => {
    const { service } = harness([{ ...chunk, origin: 'correction' }]);
    expect((await service.ask('owner', 'expiry')).sources[0]?.origin).toBe('correction');
  });
  it('returns bounded exact windows around literal terms without generated words', () => {
    const content = `${'A long introduction. '.repeat(40)}Expiry: 15/12/2026. ${'Following text. '.repeat(40)}`;
    const excerpt = literalExcerpt(content, 'expiry');
    expect(content).toContain(excerpt);
    expect(excerpt).toContain('Expiry: 15/12/2026.');
    expect(excerpt.length).toBeLessThanOrEqual(500);
  });
  it('deduplicates chunks and limits citations to five exact snippets', async () => {
    const rows = [chunk, chunk, ...Array.from({ length: 7 }, (_, index) => ({ ...chunk, chunk_id: randomUUID(), content: `Expiry statement ${index}.` }))];
    const { service } = harness(rows);
    const result = await service.ask('owner', 'expiry');
    expect(result.sources).toHaveLength(5);
    expect(result.answer).toBe(result.sources.map((source) => source.quote).join('\n\n'));
  });
  it.each(['', ' ', 'x'.repeat(2001)])('rejects malformed searches before querying', async (q) => {
    const { service, query } = harness();
    await expect(service.ask('owner', q)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('real PostgreSQL full-text ownership and source revision filters', () => {
  let database: PGlite;
  let service: SearchService;
  let owner: string;
  let visibleItem: string;
  let visibleChunk: string;
  beforeAll(async () => {
    database = new PGlite({ extensions: { vector: vectorExtension } });
    for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql']) {
      const sql = await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
      await database.exec(`BEGIN;\n${sql}\nCOMMIT;`);
    }
    const addUser = async () => {
      const id = randomUUID();
      await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1,$2,$3,$4)', [id, `${id}@example.test`, id, 'synthetic']);
      const source = randomUUID();
      await database.query("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive')", [source, id]);
      return { id, source };
    };
    const own = await addUser(); const foreign = await addUser(); owner = own.id;
    const addChunk = async (account: typeof own, overrides: { inScope?: boolean; status?: string; version?: string; content?: string } = {}) => {
      const itemId = randomUUID(); const chunkId = randomUUID();
      await database.query(`INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,status,external_link,content_version,processed_version,in_scope)
        VALUES($1::uuid,$2,$3,$1::text,'drive','Policy','application/pdf',$4,'https://drive.google.com/file/d/synthetic/view','v2',$5,$6)`,
      [itemId, account.id, account.source, overrides.status ?? 'done', overrides.version ?? 'v2', overrides.inScope ?? true]);
      await database.query("INSERT INTO extractions(user_id,item_id,doc_type) VALUES($1,$2,'health_insurance')", [account.id, itemId]);
      await database.query('INSERT INTO chunks(id,item_id,content,idx) VALUES($1,$2,$3,0)',
        [chunkId, itemId, overrides.content ?? 'Policy expiry date: 15/12/2026.']);
      return { itemId, chunkId };
    };
    const visible = await addChunk(own); visibleItem = visible.itemId; visibleChunk = visible.chunkId;
    await addChunk(foreign);
    await addChunk(own, { inScope: false });
    await addChunk(own, { version: 'v1' });
    await addChunk(own, { status: 'failed' });
    await addChunk(own, { status: 'needs_review' });
    await addChunk(own, { content: 'An unrelated appliance document.' });
    const db = { async query(sql: string, params: unknown[]) { const result = await database.query(sql, params); return { rows: result.rows }; } };
    service = new SearchService(db as unknown as DatabaseService);
  });
  afterAll(async () => { await database?.close(); });

  it('returns only accessible, current keyword matches without vector columns', async () => {
    const result = await service.ask(owner, 'expiry');
    expect(result.sources.map((source) => source.itemId)).toEqual([visibleItem]);
    expect(result.sources.map((source) => source.chunkId)).toEqual([visibleChunk]);
    expect(result.retrievalMode).toBe('lexical');
  });
  it('does not invent semantic matches when literal terms are absent', async () => {
    const result = await service.ask(owner, 'unicorn');
    expect(result).toMatchObject({ answer: "I couldn't find that", sources: [] });
  });
  it('supports phrase and OR keyword searches using database syntax', async () => {
    expect((await service.ask(owner, '"expiry date"')).sources[0]?.itemId).toBe(visibleItem);
    expect((await service.ask(owner, 'unicorn OR expiry')).sources[0]?.itemId).toBe(visibleItem);
  });
});

describe('GET /search/ask query validation', () => {
  let app: INestApplication;
  const ask = vi.fn(async () => ({ answer: "I couldn't find that", sources: [], retrievalMode: 'lexical', answerMode: 'excerpts' }));
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [SearchController], providers: [{ provide: SearchService, useValue: { ask } }] }).compile();
    app = module.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'authenticated-owner' }; next(); });
    await app.init();
  });
  afterAll(async () => { await app?.close(); });
  it('passes only the authenticated account to the service', async () => {
    await request(app.getHttpServer() as Server).get('/search/ask').query({ q: 'expiry' }).expect(200);
    expect(ask).toHaveBeenCalledWith('authenticated-owner', 'expiry');
  });
  it.each([{}, { q: '' }, { q: ' ' }, { q: 'x'.repeat(2001) }, { q: 'expiry', userId: 'another-user' }])('rejects invalid or extra query fields', async (query) => {
    await request(app.getHttpServer() as Server).get('/search/ask').query(query).expect(400);
  });
});
