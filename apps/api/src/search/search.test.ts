import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector as vectorExtension } from '@electric-sql/pglite/vector';
import { ConfigService } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../common/database.service';
import type { EmbeddingService } from '../common/embedding.service';
import { InvalidLlmOutputError, type JsonLlmRequest, type JsonLlmService } from '../extraction/json-llm.service';
import { SearchService } from './search.service';
import { SearchController } from './search.controller';
import type { GroundedAnswer } from './search.schema';

const unitVector = (position = 0) => Array.from({ length: 1024 }, (_, index) => index === position ? 1 : 0);
const chunk = {
  chunk_id: '10000000-0000-4000-8000-000000000001', item_id: '10000000-0000-4000-8000-000000000002', title: 'Health policy',
  external_link: 'https://drive.google.com/file/d/synthetic-policy/view',
  content: 'Policy expiry date: 15/12/2026. Premium: ₹18,420.', origin: 'source' as const, score: 0.03,
};
const quote = 'Policy expiry date: 15/12/2026.';
const answer = (): GroundedAnswer => ({ found: true, answer: quote, citations: [{ chunkId: chunk.chunk_id, quote }] });
function harness(result = answer(), rows: Array<Omit<typeof chunk, 'origin'> & { origin: 'source' | 'extraction' | 'correction' }> = [chunk]) {
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows }));
  const embed = vi.fn(async (_texts: string[], _kind: 'query' | 'document') => [unitVector()]);
  const generate = vi.fn(async (_request: unknown) => result);
  const service = new SearchService({ query } as unknown as DatabaseService, { model: 'voyage-3.5', embed } as unknown as EmbeddingService, { generate } as unknown as JsonLlmService, new ConfigService());
  return { query, embed, generate, service };
}

describe('source-grounded answers', () => {
  it('returns only literal supported answers and source links', async () => {
    const { service } = harness();
    const result = await service.ask('owner', 'When does the policy expire?');
    expect(result).toMatchObject({ answer: quote, retrievalMode: 'hybrid', sources: [{ itemId: chunk.item_id, externalLink: chunk.external_link, quote, origin: 'source' }] });
  });
  it.each([
    { ...answer(), answer: 'Your policy expires tomorrow.' },
    { ...answer(), citations: [{ chunkId: randomUUID(), quote }] },
    { ...answer(), answer: 'Policy expiry date: 30/12/2026.', citations: [{ chunkId: chunk.chunk_id, quote: 'Policy expiry date: 30/12/2026.' }] },
    { found: false, answer: "I couldn't find that", citations: [] },
    { found: true, answer: 'Unsupported fact', citations: [] },
  ] satisfies GroundedAnswer[])('rejects unsupported answers, quotes and source IDs', async (invalid) => {
    const { service } = harness(invalid);
    await expect(service.ask('owner', 'Expiry?')).resolves.toMatchObject({ answer: "I couldn't find that", sources: [] });
  });
  it('does not call the LLM when nothing is retrieved', async () => {
    const { service, generate } = harness(answer(), []);
    await expect(service.ask('owner', 'Expiry?')).resolves.toMatchObject({ answer: "I couldn't find that", sources: [] });
    expect(generate).not.toHaveBeenCalled();
  });
  it('masks the question before both embedding and answering', async () => {
    const { service, embed, generate } = harness();
    await service.ask('owner', 'What expires for PAN ABCDE1234F and policy SH-987654321?');
    const sent = JSON.stringify([embed.mock.calls, generate.mock.calls]);
    expect(sent).not.toContain('ABCDE1234F');
    expect(sent).not.toContain('SH-987654321');
  });
  it('labels lexical-only fallback explicitly when embeddings are unavailable', async () => {
    const { service, embed, query } = harness();
    embed.mockRejectedValue(new Error('Synthetic outage'));
    const result = await service.ask('owner', 'expiry');
    expect(result).toMatchObject({ retrievalMode: 'lexical', degradedReason: 'embedding_unavailable' });
    expect(query.mock.calls[0]![0]).not.toContain('<=>');
  });
  it('distinguishes provider downtime from missing evidence', async () => {
    const { service, generate } = harness();
    generate.mockRejectedValue(new Error('provider outage and secret details'));
    await expect(service.ask('owner', 'Expiry?')).rejects.toThrow('answer service is unavailable');
  });
  it('returns not-found after invalid structured answers exhaust their retry', async () => {
    const { service, generate } = harness();
    generate.mockRejectedValue(new InvalidLlmOutputError());
    await expect(service.ask('owner', 'Expiry?')).resolves.toMatchObject({ answer: "I couldn't find that", sources: [] });
  });
  it('keeps correction provenance visible', async () => {
    const { service } = harness(answer(), [{ ...chunk, origin: 'correction' }]);
    expect((await service.ask('owner', 'Expiry?')).sources[0]?.origin).toBe('correction');
  });
});

describe('real pgvector + full-text retrieval ownership and revision filters', () => {
  let database: PGlite;
  let service: SearchService;
  let owner: string;
  let visibleItem: string;
  let visibleChunk: string;
  const seenChunks: string[][] = [];
  const embedding = { model: 'voyage-3.5', embed: vi.fn(async () => [unitVector()]) };

  beforeAll(async () => {
    database = new PGlite({ extensions: { vector: vectorExtension } });
    for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql']) {
      const sql = await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
      await database.exec(`BEGIN;\n${sql}\nCOMMIT;`);
    }
    await database.exec('SET search_path=public,extensions,pg_catalog');
    const addUser = async () => {
      const id = randomUUID();
      await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1,$2,$3,$4)', [id, `${id}@example.test`, id, 'synthetic']);
      const source = randomUUID();
      await database.query("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive')", [source, id]);
      return { id, source };
    };
    const own = await addUser(); const foreign = await addUser(); owner = own.id;
    const addChunk = async (account: typeof own, overrides: { inScope?: boolean; status?: string; version?: string; model?: string; content?: string; direction?: number } = {}) => {
      const itemId = randomUUID(); const chunkId = randomUUID();
      await database.query(`INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,status,external_link,content_version,processed_version,in_scope)
        VALUES($1::uuid,$2,$3,$1::text,'drive','Policy','application/pdf',$4,'https://drive.google.com/file/d/synthetic/view','v2',$5,$6)`,
      [itemId, account.id, account.source, overrides.status ?? 'done', overrides.version ?? 'v2', overrides.inScope ?? true]);
      await database.query("INSERT INTO extractions(user_id,item_id,doc_type) VALUES($1,$2,'health_insurance')", [account.id, itemId]);
      await database.query('INSERT INTO chunks(id,item_id,content,idx,embedding,embedding_model) VALUES($1,$2,$3,0,$4::vector,$5)',
        [chunkId, itemId, overrides.content ?? 'Policy expiry date: 15/12/2026.', JSON.stringify(unitVector(overrides.direction)), overrides.model ?? 'voyage-3.5']);
      return { itemId, chunkId };
    };
    const visible = await addChunk(own); visibleItem = visible.itemId; visibleChunk = visible.chunkId;
    await addChunk(foreign);
    await addChunk(own, { inScope: false });
    await addChunk(own, { version: 'v1' });
    await addChunk(own, { status: 'failed' });
    await addChunk(own, { model: 'different-embedding-model', content: 'Secret unrelated fixture.' });
    await addChunk(own, { direction: 1, content: 'An unrelated appliance document.' });
    const db = { async query(sql: string, params: unknown[]) { const result = await database.query(sql, params); return { rows: result.rows }; } };
    const llm = { async generate<T>(request: JsonLlmRequest<T>) {
      const input = JSON.parse(request.text) as { excerpts: Array<{ chunkId: string; content: string }> };
      seenChunks.push(input.excerpts.map((entry) => entry.chunkId));
      const first = input.excerpts[0]!;
      return request.schema.parse({ found: true, answer: first.content, citations: [{ chunkId: first.chunkId, quote: first.content }] });
    } };
    service = new SearchService(db as unknown as DatabaseService, embedding as unknown as EmbeddingService, llm as unknown as JsonLlmService, new ConfigService());
  });
  afterAll(async () => { await database?.close(); });

  it('fuses lexical and same-model cosine matches and excludes inaccessible/stale rows', async () => {
    const result = await service.ask(owner, 'expiry');
    expect(result.sources.map((source) => source.itemId)).toEqual([visibleItem]);
    expect(seenChunks.at(-1)).toEqual([visibleChunk]);
    expect(result.retrievalMode).toBe('hybrid');
  });
  it('does semantic retrieval when literal query terms do not match', async () => {
    const result = await service.ask(owner, 'When does my family cover end?');
    expect(result.sources.map((source) => source.itemId)).toEqual([visibleItem]);
    expect(seenChunks.at(-1)).toEqual([visibleChunk]);
  });
  it('executes lexical fallback with the same ownership rules', async () => {
    embedding.embed.mockRejectedValueOnce(new Error('Unavailable'));
    const result = await service.ask(owner, 'expiry');
    expect(result.sources.map((source) => source.itemId)).toEqual([visibleItem]);
    expect(result).toMatchObject({ retrievalMode: 'lexical', degradedReason: 'embedding_unavailable' });
  });
});

describe('GET /search/ask query validation', () => {
  let app: INestApplication;
  const ask = vi.fn(async () => ({ answer: "I couldn't find that", sources: [], retrievalMode: 'hybrid' }));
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
