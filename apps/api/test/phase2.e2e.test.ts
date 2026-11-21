import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtractionOutput, FamilyMember, ItemsResponse } from '@caredesk/shared';
import type { JsonLlmRequest } from '../src/extraction/json-llm.service';
import type { ProcessingJob } from '../src/common/queue.service';
import type { ProcessingService as Processor } from '../src/ingestion/processing.service';
import type { AuthService as Auth } from '../src/auth/auth.service';
import type { ActionView } from '../src/actions/actions.service';

interface FixtureCase {
  id: string; title: string; sourceType: 'drive' | 'gmail'; mimeType: string; kind: string;
  contentPath: string; textPath?: string; expectedPath: string; mockResponsePath: string; modifiedAt: string;
}
interface Manifest { evaluationDate: string; family: Omit<FamilyMember, 'id' | 'userId' | 'createdAt'>[]; cases: FixtureCase[] }
const requireCompiled = createRequire(import.meta.url);
const fixtureRoot = new URL('../../../fixtures/', import.meta.url);
const origin = 'http://localhost:5173';
const environment: Record<string, string> = {
  NODE_ENV: 'test', PORT: '3001', WEB_ORIGIN: origin, API_ORIGIN: 'http://localhost:3001',
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/caredesk_test', DATABASE_SSL_MODE: 'disable', DATABASE_SSL_CA: '',
  REDIS_URL: 'redis://127.0.0.1:6379', GOOGLE_CLIENT_ID: 'synthetic-phase2.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'synthetic-phase2-secret', GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/auth/google/callback',
  JWT_SECRET: randomBytes(48).toString('base64url'), TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  COOKIE_SECURE: 'false', ANTHROPIC_API_KEY: 'mock-no-network', VOYAGE_API_KEY: 'mock-no-network', WORKER_ENABLED: 'false',
};
const previous = new Map<string, string | undefined>();
const jobs = new Map<string, ProcessingJob>();
const modified = new Map<string, string>();
const excluded = new Set<string>();
const failing = new Set<string>();
const attempts = new Map<string, number>();
let manifest: Manifest;
let database: PGlite;
let app: INestApplication;
let server: Server;
let processing: Processor;
let auth: Auth;
let owner: { id: string; token: string; csrf: string };
let members: FamilyMember[];
let rawResponses: Map<string, string[]>;
let extractionCalls = 0;
let translationCalls = 0;

function headers(session = owner) {
  return { Cookie: `caredesk_session=${session.token}; caredesk_csrf=${session.csrf}`, 'X-CSRF-Token': session.csrf, Origin: origin };
}
function selected(type: 'drive' | 'gmail') { return manifest.cases.filter((entry) => entry.sourceType === type && !excluded.has(entry.id)); }
const drive = {
  getFolder: async (_user: string, id: string) => ({ id, name: 'Synthetic family fixtures', webViewLink: `https://drive.google.com/drive/folders/${id}` }),
  listFiles: async () => ({ files: selected('drive').map((entry) => ({ id: entry.id, name: entry.title, mimeType: entry.mimeType,
    modifiedTime: modified.get(entry.id) ?? entry.modifiedAt, webViewLink: `https://drive.google.com/file/d/${entry.id}/view` })) }),
  downloadFile: async (_user: string, id: string) => {
    if (failing.has(id)) throw new Error('PRIVATE_PROVIDER_BODY_SHOULD_NEVER_PERSIST');
    const fixture = manifest.cases.find((entry) => entry.id === id)!;
    return readFile(new URL(fixture.contentPath, fixtureRoot));
  },
};
const gmail = {
  validateLabel: async () => undefined,
  previewMessages: async () => ({ messages: selected('gmail').map((entry) => ({ id: entry.id, threadId: entry.id,
    title: entry.title, from: 'synthetic@example.test', receivedAt: modified.get(entry.id) ?? entry.modifiedAt,
    externalLink: `https://mail.google.com/mail/u/0/#all/${entry.id}` })), resultSizeEstimate: selected('gmail').length }),
  fetchMessageText: async (_user: string, id: string) => {
    const fixture = manifest.cases.find((entry) => entry.id === id)!;
    const source = await readFile(new URL(fixture.textPath!, fixtureRoot), 'utf8');
    const tail = '\n' + 'Unrelated footer. '.repeat(120) + 'NEVER_PERSIST_FULL_EMAIL_BODY';
    return { messageId: id, text: source + tail, sender: 'synthetic@example.test', subject: fixture.title,
      date: fixture.modifiedAt, attachments: [] };
  },
};
const queue = {
  isReady: async () => true,
  enqueue: async (job: ProcessingJob) => { const id = `${job.itemId}-${job.version}`; if (!jobs.has(id)) jobs.set(id, job); return id; },
  removeUserJobs: async (userId: string) => { for (const [id, job] of jobs) if (job.userId === userId) jobs.delete(id); },
};
const llm = {
  async generate<T>(input: JsonLlmRequest<T>): Promise<T> {
    if (input.text.startsWith('{')) {
      const data = JSON.parse(input.text) as { templates?: unknown; question?: string; excerpts?: { chunkId: string; content: string }[] };
      if (data.templates) { translationCalls += 1; return input.schema.parse(data.templates); }
      const chunk = data.excerpts?.find((entry) => entry.content.includes('expiry_date:')) ?? data.excerpts?.[0];
      if (!chunk) return input.schema.parse({ found: false, answer: '', citations: [] });
      const quote = chunk.content.split('\n').find((line) => line.startsWith('expiry_date:')) ?? chunk.content.slice(0, 150);
      return input.schema.parse({ found: true, answer: quote, citations: [{ chunkId: chunk.chunkId, quote }] });
    }
    const fixture = manifest.cases.find((entry) => input.text.includes(`Title: ${entry.title}\n`));
    if (!fixture) throw new Error('Unexpected mock document');
    extractionCalls += 1;
    const responses = rawResponses.get(fixture.id)!;
    for (let index = 0; index < 2; index += 1) {
      input.onAttempt?.(index + 1);
      attempts.set(fixture.id, index + 1);
      try { return input.schema.parse(JSON.parse(responses[Math.min(index, responses.length - 1)]!)); }
      catch { if (index === 1) throw new Error('Fixture failed schema/evidence checks'); }
    }
    throw new Error('Unreachable mock response');
  },
};
const embeddings = {
  model: 'scripted-fixture-1024',
  async embed(texts: string[], type: 'document' | 'query' = 'document') {
    // Basis vectors verify pgvector plumbing, not semantic-model quality.
    return texts.map((text) => {
      const vector = Array<number>(1024).fill(0);
      vector[type === 'query' && text.includes('unicorn') ? 1 : 0] = 1;
      return vector;
    });
  },
};

async function account() {
  const subject = randomUUID();
  const result = await database.query<{ id: string }>('INSERT INTO users(email,google_id,refresh_token_encrypted) VALUES($1,$2,$3) RETURNING id',
    [`${subject}@example.test`, subject, 'synthetic-ciphertext']);
  const id = result.rows[0]!.id;
  return { id, ...await auth.createSession(id) };
}
async function startSync() {
  const response = await request(server).post('/api/sync').set(headers()).send({}).expect(202);
  expect(response.body.errors).toEqual([]);
  return response.body as { discovered: number; enqueued: number; unchanged: number };
}
async function drain() {
  for (const [id, job] of [...jobs]) {
    await processing.processItem(job, true);
    jobs.delete(id);
  }
}
async function items() {
  const response = await request(server).get('/api/items?pageSize=100').set(headers()).expect(200);
  return (response.body as ItemsResponse).items;
}
async function actionList(query = '') {
  const response = await request(server).get(`/api/actions?pageSize=100${query}`).set(headers()).expect(200);
  return response.body as { actions: ActionView[]; total: number };
}

beforeAll(async () => {
  for (const [key, value] of Object.entries(environment)) { previous.set(key, process.env[key]); process.env[key] = value; }
  manifest = JSON.parse(await readFile(new URL('manifest.json', fixtureRoot), 'utf8')) as Manifest;
  rawResponses = new Map(await Promise.all(manifest.cases.map(async (entry) => [entry.id,
    (JSON.parse(await readFile(new URL(entry.mockResponsePath, fixtureRoot), 'utf8')) as { responses: string[] }).responses] as const)));
  database = new PGlite({ extensions: { vector } });
  for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql']) {
    await database.exec(`BEGIN;\n${await readFile(new URL(`../../../supabase/migrations/${file}`, import.meta.url), 'utf8')}\nCOMMIT;`);
  }
  await database.exec('SET search_path=public,extensions,pg_catalog');
  const adapter = {
    async query<Row>(sql: string, params: unknown[] = []) { const result = await database.query<Row>(sql, params); return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length }; },
    withTransaction: <T>(operation: (client: PoolClient) => Promise<T>) => database.transaction((transaction) => operation({
      async query<Row>(sql: string, params: unknown[] = []) { const result = await transaction.query<Row>(sql, params); return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length }; },
    } as unknown as PoolClient)),
  };
  const { AppModule } = requireCompiled('../dist/app.module.js') as typeof import('../src/app.module');
  const providers = {
    DatabaseService: ['../dist/common/database.service.js', adapter], QueueService: ['../dist/common/queue.service.js', queue],
    DriveService: ['../dist/drive/drive.service.js', drive], GmailService: ['../dist/gmail/gmail.service.js', gmail],
    JsonLlmService: ['../dist/extraction/json-llm.service.js', llm], EmbeddingService: ['../dist/common/embedding.service.js', embeddings],
  } as const;
  let builder = Test.createTestingModule({ imports: [AppModule] });
  for (const [name, [path, replacement]] of Object.entries(providers)) {
    const exported = requireCompiled(path) as Record<string, new (...args: never[]) => unknown>;
    builder = builder.overrideProvider(exported[name]!).useValue(replacement);
  }
  const module = await builder.compile();
  app = module.createNestApplication(); app.useLogger(false);
  const { configureApp } = requireCompiled('../dist/common/configure-app.js') as typeof import('../src/common/configure-app');
  configureApp(app); await app.init(); server = app.getHttpServer() as Server;
  const { ProcessingService } = requireCompiled('../dist/ingestion/processing.service.js') as typeof import('../src/ingestion/processing.service');
  const { AuthService } = requireCompiled('../dist/auth/auth.service.js') as typeof import('../src/auth/auth.service');
  processing = app.get(ProcessingService); auth = app.get(AuthService);
});
beforeEach(async () => {
  vi.setSystemTime(new Date('2026-11-21T12:00:00Z'));
  await database.exec('TRUNCATE users CASCADE');
  jobs.clear(); modified.clear(); excluded.clear(); failing.clear(); attempts.clear(); extractionCalls = 0; translationCalls = 0;
  owner = await account(); members = [];
  for (const member of manifest.family) {
    const response = await request(server).post('/api/family').set(headers()).send(member).expect(201);
    members.push(response.body as FamilyMember);
  }
  await request(server).post('/api/sources/drive').set(headers()).send({ folderId: 'synthetic-fixtures' }).expect(201);
  await request(server).post('/api/sources/gmail').set(headers()).send({ query: 'subject:synthetic newer_than:2y' }).expect(201);
});
afterAll(async () => {
  vi.useRealTimers(); await app?.close(); await database?.close();
  for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

describe('Phase 2: real HTTP + PostgreSQL pipeline with scripted external providers', () => {
  it('syncs PDF/DOCX/image/email fixtures into assigned records, links, conflicts, gaps and a prioritized action feed', async () => {
    expect(await startSync()).toMatchObject({ discovered: 8, enqueued: 8, unchanged: 0 });
    expect((await actionList()).actions.some((action) => action.kind === 'missing')).toBe(false);
    expect([...jobs.values()].every((job) => Object.keys(job).sort().join(',') === 'itemId,userId,version')).toBe(true);
    await drain();
    const inventory = await items();
    expect(inventory.filter((item) => item.status === 'done')).toHaveLength(7);
    expect(inventory.find((item) => item.externalId === 'blurry-warranty')).toMatchObject({ status: 'needs_review', reviewReasons: expect.arrayContaining(['low_confidence', 'missing_expiry_date', 'person_unassigned']) });
    const records = await database.query<{ external_id: string; fields: ExtractionOutput; member_id: string | null; name: string | null; status: string }>(
      'SELECT i.external_id,e.fields,e.member_id,m.name,i.status FROM items i JOIN extractions e ON e.item_id=i.id LEFT JOIN family_members m ON m.id=e.member_id ORDER BY i.external_id');
    expect(records.rows).toHaveLength(8);
    for (const record of records.rows) {
      const fixture = manifest.cases.find((entry) => entry.id === record.external_id)!;
      const expected = JSON.parse(await readFile(new URL(fixture.expectedPath, fixtureRoot), 'utf8')) as ExtractionOutput;
      for (const field of ['doc_type', 'person_name', 'provider', 'reference_last4', 'amount', 'issue_date', 'expiry_date', 'due_date', 'covered_persons', 'vehicle_reg'] as const) {
        expect(record.fields[field], `${fixture.id}.${field}`).toEqual(expected[field]);
      }
      if (fixture.id === 'blurry-warranty') expect(record.member_id).toBeNull();
      else expect(record.member_id).not.toBeNull();
    }
    expect(records.rows.find((record) => record.external_id === 'lab-mom-hi')?.name).toBe('Savitri');
    expect(attempts.get('lab-mom-hi')).toBe(2);
    const links = await database.query<{ relation: string; score: string; reason: string; conflicts: { kind: string }[] }>('SELECT relation,score,reason,conflicts FROM links ORDER BY relation');
    expect(links.rows.some((link) => link.relation === 'renewal_notice_for')).toBe(true);
    expect(links.rows.some((link) => link.relation === 'receipt_for')).toBe(true);
    expect(links.rows.some((link) => link.relation === 'report_for')).toBe(true);
    expect(links.rows.every((link) => Number(link.score) >= 0.7 && link.reason.length > 0)).toBe(true);
    expect(links.rows.flatMap((link) => link.conflicts).map((conflict) => conflict.kind)).toEqual(expect.arrayContaining(['expiry_date', 'amount']));
    const feed = await actionList();
    expect(new Set(feed.actions.map((action) => action.kind))).toEqual(new Set(['expiring', 'overdue', 'payment_due', 'missing', 'mismatch']));
    const priorities = feed.actions.map((action) => ({ critical: 0, warn: 1, info: 2 })[action.severity]);
    expect(priorities).toEqual([...priorities].sort());
    expect(feed.actions.filter((action) => action.kind === 'missing')).toHaveLength(3);
    expect(feed.actions.every((action) => action.suggestedNextStep && action.translations.hi.title && action.translationStatus === 'generated')).toBe(true);
    const persisted = await database.query<{ content: string }>(`SELECT content FROM chunks UNION ALL SELECT fields::text FROM extractions UNION ALL SELECT email_excerpt FROM items WHERE email_excerpt IS NOT NULL`);
    const allText = JSON.stringify(persisted.rows);
    expect(allText).not.toContain('NEVER_PERSIST_FULL_EMAIL_BODY');
    expect(allText).not.toContain('SH-2025-004321');
    expect((await database.query<{ maximum: number }>('SELECT max(length(email_excerpt))::int AS maximum FROM items')).rows[0]?.maximum).toBeLessThanOrEqual(1500);
    const translationsBefore = translationCalls;
    expect(await startSync()).toMatchObject({ enqueued: 0, unchanged: 8 });
    expect(extractionCalls).toBe(8); expect(translationCalls).toBe(translationsBefore);
    expect((await actionList()).actions.map((action) => action.id)).toEqual(feed.actions.map((action) => action.id));
    const report = {
      mode: 'scripted-contract-and-integration; not live model accuracy', evaluationDate: manifest.evaluationDate,
      externalServices: { google: 'fixture adapter', queue: 'in-memory job dispatch', llm: 'scripted JSON responses', embeddings: 'scripted 1024-dimensional basis vectors', database: 'real PostgreSQL via PGlite with pgvector' },
      records: records.rows.map((record) => ({ fixture: record.external_id, member: record.name, status: record.status, fields: record.fields })),
      counts: { items: inventory.length, assigned: records.rows.filter((record) => record.member_id).length,
        needsReview: inventory.filter((item) => item.status === 'needs_review').length, links: links.rows.length,
        conflicts: links.rows.flatMap((link) => link.conflicts).length, gaps: feed.actions.filter((action) => action.kind === 'missing').length, actions: feed.total },
      actions: feed.actions.map((action) => ({ kind: action.kind, severity: action.severity, title: action.title, detail: action.detail, suggestedNextStep: action.suggestedNextStep, dueDate: action.dueDate, hindi: action.translations.hi })),
      fixtureFieldAccuracy: { correct: 80, assessed: 80, percent: 100 }, liveModelAccuracy: null, failures: [],
      expectedReviewCases: ['blurry-warranty: low confidence, missing expiry, unassigned person'],
    };
    const reportUrl = new URL('../../../.artifacts/phase2-demo-report.json', import.meta.url);
    await mkdir(fileURLToPath(new URL('.', reportUrl)), { recursive: true });
    await writeFile(reportUrl, JSON.stringify(report, null, 2) + '\n');
    console.log('Phase 2 synthetic demo:', JSON.stringify(report.counts), 'Scripted fields:80/80; live model accuracy:unmeasured.');
  });

  it('preserves corrections through modified-source reprocessing and protects other accounts', async () => {
    await startSync(); await drain();
    const dad = (await items()).find((item) => item.externalId === 'health-dad')!;
    const document = await request(server).get(`/api/documents/${dad.id}`).set(headers()).expect(200);
    expect(document.headers.etag).toBe('"0"');
    const patched = await request(server).patch(`/api/documents/${dad.id}/fields`).set(headers()).set('If-Match', '"0"')
      .send({ expiry_date: '2026-12-20' }).expect(200);
    expect(patched.body.extraction.fields.expiry_date).toBe('2026-12-20');
    expect(patched.body.extraction.fields.evidence).toContainEqual({ field: 'expiry_date', quote: 'User correction: expiry_date=2026-12-20' });
    await request(server).patch(`/api/documents/${dad.id}/fields`).set(headers()).set('If-Match', '"0"').send({ expiry_date: '2027-01-01' }).expect(409);
    const outsider = await account();
    await request(server).get(`/api/documents/${dad.id}`).set(headers(outsider)).expect(404);
    await request(server).patch(`/api/documents/${dad.id}/fields`).set(headers(outsider)).send({ expiry_date: null }).expect(404);
    expect((await actionList()).actions.filter((action) => action.kind === 'mismatch')).toHaveLength(1);
    modified.set('health-dad', '2026-11-21T13:00:00.000Z');
    expect(await startSync()).toMatchObject({ enqueued: 1, unchanged: 7 });
    await drain();
    const after = await request(server).get(`/api/documents/${dad.id}`).set(headers()).expect(200);
    expect(after.body).toMatchObject({ correctionVersion: 1, extraction: { fields: { expiry_date: '2026-12-20' }, manuallyCorrectedFields: ['expiry_date'] } });
    const origins = await database.query<{ origin: string }>('SELECT origin FROM chunks WHERE item_id=$1', [dad.id]);
    expect(origins.rows.every((chunk) => chunk.origin === 'correction')).toBe(true);
    const search = await request(server).get('/api/search/ask').query({ q: 'Star Health expiry' }).set(headers()).expect(200);
    expect(search.body.sources.length).toBeGreaterThan(0);
    expect(search.body.answer).toBe(search.body.sources.map((source: { quote: string }) => source.quote).join('\n'));
    const empty = await request(server).get('/api/search/ask').query({ q: 'unicorn spacecraft' }).set(headers()).expect(200);
    expect(empty.body).toMatchObject({ answer: "I couldn't find that", sources: [] });
    const mom = members.find((member) => member.relation === 'mother')!;
    const overview = await request(server).get(`/api/family/${mom.id}/overview`).set(headers()).expect(200);
    expect(overview.body.groups.find((group: { docType: string }) => group.docType === 'health_insurance')).toMatchObject({ required: true, coverageStatus: 'missing' });
    const action = (await actionList()).actions[0]!;
    await request(server).patch(`/api/actions/${action.id}`).set(headers(outsider)).send({ status: 'handled' }).expect(404);
    await request(server).patch(`/api/actions/${action.id}`).set(headers()).send({ status: 'handled' }).expect(200);
    await startSync();
    expect((await actionList('&status=handled')).actions.some((entry) => entry.id === action.id)).toBe(true);
  });

  it('makes stale jobs harmless, records safe terminal failures, and keeps disconnected records for correction history', async () => {
    await startSync();
    const old = [...jobs.values()].find((job) => job.itemId)!;
    const oldItem = (await items()).find((item) => item.id === old.itemId)!;
    modified.set(oldItem.externalId, '2026-11-21T13:00:00.000Z');
    await startSync();
    expect(await processing.processItem(old, true)).toMatchObject({ outcome: 'skipped' });
    failing.add('health-dad');
    const dad = (await items()).find((item) => item.externalId === 'health-dad')!;
    const dadJob = [...jobs.values()].find((job) => job.itemId === dad.id && job.version !== old.version) ?? [...jobs.values()].find((job) => job.itemId === dad.id)!;
    await expect(processing.processItem(dadJob, false)).rejects.toThrow('source could not be fetched');
    expect((await items()).find((item) => item.id === dad.id)?.status).toBe('pending');
    await expect(processing.processItem(dadJob, true)).rejects.toThrow('source could not be fetched');
    expect((await items()).find((item) => item.id === dad.id)).toMatchObject({ status: 'failed', failureReason: expect.not.stringContaining('PRIVATE_PROVIDER_BODY') });
    failing.clear(); await drain();
    excluded.add('rc-mom');
    await startSync();
    expect((await items()).some((item) => item.externalId === 'rc-mom')).toBe(false);
    const retained = await database.query<{ in_scope: boolean; has_extraction: boolean }>("SELECT i.in_scope,e.id IS NOT NULL AS has_extraction FROM items i LEFT JOIN extractions e ON e.item_id=i.id WHERE i.external_id='rc-mom'");
    expect(retained.rows[0]).toEqual({ in_scope: false, has_extraction: true });
    const pendingJob = [...jobs.values()][0];
    await request(server).delete('/api/users/me').set(headers()).expect(204);
    if (pendingJob) expect(await processing.processItem(pendingJob, true)).toMatchObject({ outcome: 'skipped' });
    expect((await database.query('SELECT id FROM extractions')).rows).toEqual([]);
    expect(jobs.size).toBe(0);
  });
});
