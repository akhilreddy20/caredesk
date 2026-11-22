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
import type { DocumentDraft, ExtractionOutput, FamilyMember, ItemsResponse } from '@caredesk/shared';
import type { ExtractionService } from '../src/extraction/extraction.service';
import type { ProcessingJob } from '../src/common/queue.service';
import type { ProcessingService as Processor } from '../src/ingestion/processing.service';
import type { AuthService as Auth } from '../src/auth/auth.service';
import type { ActionView } from '../src/actions/actions.service';

interface FixtureCase {
  id: string; title: string; sourceType: 'drive' | 'gmail'; mimeType: string; kind: string;
  contentPath: string; textPath?: string; expectedPath: string; modifiedAt: string;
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
  COOKIE_SECURE: 'false', WORKER_ENABLED: 'false', EXTRACTION_MODE: 'rules', OCR_ENABLED: 'false', LOCAL_ONLY_MODE: 'true',
};
const previous = new Map<string, string | undefined>();
const jobs = new Map<string, ProcessingJob>();
const modified = new Map<string, string>();
const excluded = new Set<string>();
const failing = new Set<string>();
const downloads: string[] = [];
const extraFixtures: FixtureCase[] = [];
const contentOverrides = new Map<string, string>();
let manifest: Manifest;
let database: PGlite;
let app: INestApplication;
let server: Server;
let processing: Processor;
let auth: Auth;
let owner: { id: string; token: string; csrf: string };
let members: FamilyMember[];
let extractionCalls = 0;
let restoreNetwork: (() => void) | undefined;
const externalCalls: string[] = [];

function headers(session = owner) {
  return { Cookie: `caredesk_session=${session.token}; caredesk_csrf=${session.csrf}`, 'X-CSRF-Token': session.csrf, Origin: origin };
}
function selected(type: 'drive' | 'gmail') { return [...manifest.cases, ...extraFixtures].filter((entry) => entry.sourceType === type && !excluded.has(entry.id)); }
const drive = {
  getFolder: async (_user: string, id: string) => ({ id, name: 'Synthetic family fixtures', webViewLink: `https://drive.google.com/drive/folders/${id}` }),
  listFiles: async () => ({ files: selected('drive').map((entry) => ({ id: entry.id, name: entry.title, mimeType: entry.mimeType,
    modifiedTime: modified.get(entry.id) ?? entry.modifiedAt, webViewLink: `https://drive.google.com/file/d/${entry.id}/view` })) }),
  downloadFile: async (_user: string, id: string) => {
    downloads.push(id);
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
    const fixture = [...manifest.cases, ...extraFixtures].find((entry) => entry.id === id)!;
    const source = contentOverrides.get(id) ?? await readFile(new URL(fixture.textPath!, fixtureRoot), 'utf8');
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
async function account() {
  const subject = randomUUID();
  const result = await database.query<{ id: string }>("INSERT INTO users(email,google_id,refresh_token_encrypted,sender_allowlist) VALUES($1,$2,$3,ARRAY['example.test']) RETURNING id",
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

async function reviewUncertainRecords() {
  const scan = (await items()).find((item) => item.externalId === 'blurry-warranty')!;
  const document = await request(server).get(`/api/documents/${scan.id}`).set(headers()).expect(200);
  // Synthetic human input is deliberate and independent of parser expectations.
  await request(server).patch(`/api/documents/${scan.id}/fields`).set(headers()).set('If-Match', document.headers.etag)
    .send({ reviewed: true, doc_type: 'other', person_name: 'Akhil', summary: 'A household purchase record checked by its owner.' }).expect(200);
  const notice = (await items()).find((item) => item.externalId === 'renewal-self-unpaid')!;
  const noticeDoc = await request(server).get(`/api/documents/${notice.id}`).set(headers()).expect(200);
  // The notice's previous-policy date is deliberately not promoted to current expiry.
  await request(server).patch(`/api/documents/${notice.id}/fields`).set(headers()).set('If-Match', noticeDoc.headers.etag)
    .send({ reviewed: true }).expect(200);
}

beforeAll(async () => {
  for (const [key, value] of Object.entries(environment)) { previous.set(key, process.env[key]); process.env[key] = value; }
  manifest = JSON.parse(await readFile(new URL('manifest.json', fixtureRoot), 'utf8')) as Manifest;
  database = new PGlite({ extensions: { vector } });
  for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql', '0004_local_first_privacy.sql', '0005_local_correction_rules.sql', '0006_mask_vehicle_identifiers.sql']) {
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
  const { ExtractionService: Extractor } = requireCompiled('../dist/extraction/extraction.service.js') as typeof import('../src/extraction/extraction.service');
  const extractor = app.get<ExtractionService>(Extractor);
  const realExtract = extractor.extract.bind(extractor);
  vi.spyOn(extractor, 'extract').mockImplementation((input) => { extractionCalls += 1; return realExtract(input); });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    externalCalls.push(String(input));
    throw new Error('External HTTP is forbidden in the model-free processing test');
  });
  // The actual process guard stays installed for the entire sync-to-actions flow.
  // Only this explicitly bound test HTTP port is exempted for authenticated requests.
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.');
  const { installNetworkGuard } = requireCompiled('../dist/common/network-guard.js') as typeof import('../src/common/network-guard');
  restoreNetwork = installNetworkGuard({ testHttpPorts: [address.port] });
});
beforeEach(async () => {
  vi.setSystemTime(new Date('2026-11-21T12:00:00Z'));
  await database.exec('TRUNCATE users CASCADE');
  jobs.clear(); modified.clear(); excluded.clear(); failing.clear(); downloads.length = 0; externalCalls.length = 0; extractionCalls = 0;
  extraFixtures.length = 0; contentOverrides.clear();
  owner = await account(); members = [];
  for (const member of manifest.family) {
    const response = await request(server).post('/api/family').set(headers()).send(member).expect(201);
    members.push(response.body as FamilyMember);
  }
  await request(server).post('/api/sources/drive').set(headers()).send({ folderId: 'synthetic-fixtures' }).expect(201);
  await request(server).post('/api/sources/gmail').set(headers()).send({ query: 'subject:synthetic newer_than:2y' }).expect(201);
});
afterAll(async () => {
  restoreNetwork?.(); vi.restoreAllMocks(); vi.useRealTimers(); await app?.close(); await database?.close();
  for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

describe('Phase 2: actual local parsers, HTTP, PostgreSQL, and no AI providers', () => {
  it('syncs PDF/DOCX/image/email fixtures into assigned records, links, conflicts, gaps and a prioritized action feed', async () => {
    expect(await startSync()).toMatchObject({ discovered: 8, enqueued: 8, unchanged: 0 });
    expect((await actionList()).actions.some((action) => action.kind === 'missing')).toBe(false);
    expect([...jobs.values()].every((job) => Object.keys(job).sort().join(',') === 'itemId,userId,version')).toBe(true);
    await drain();
    const inventory = await items();
    expect(inventory.filter((item) => item.status === 'done')).toHaveLength(6);
    expect(inventory.filter((item) => item.status === 'needs_review')).toHaveLength(2);
    expect(inventory.find((item) => item.externalId === 'blurry-warranty')).toMatchObject({ status: 'needs_review', reviewReasons: expect.arrayContaining(['low_confidence', 'manual_entry_required', 'person_unassigned']) });
    const records = await database.query<{ external_id: string; fields: ExtractionOutput; vehicle_reg: string | null; member_id: string | null; name: string | null; status: string }>(
      'SELECT i.external_id,e.fields,e.vehicle_reg,e.member_id,m.name,i.status FROM items i JOIN extractions e ON e.item_id=i.id LEFT JOIN family_members m ON m.id=e.member_id ORDER BY i.external_id');
    expect(records.rows).toHaveLength(8);
    for (const record of records.rows) {
      const fixture = manifest.cases.find((entry) => entry.id === record.external_id)!;
      const expected = JSON.parse(await readFile(new URL(fixture.expectedPath, fixtureRoot), 'utf8')) as ExtractionOutput;
      for (const field of ['doc_type', 'person_name', 'provider', 'reference_last4', 'amount', 'issue_date', 'expiry_date', 'due_date', 'covered_persons', 'vehicle_reg'] as const) {
        if (fixture.id === 'lab-mom-hi' && field === 'person_name') expect(record.fields[field]).toBe('सावित्री');
        else if (fixture.id === 'renewal-self-unpaid' && field === 'expiry_date') expect(record.fields[field]).toBeNull();
        else if (field === 'vehicle_reg') expect(record.fields[field]).toBe(expected.vehicle_reg?.slice(-4) ?? null);
        else expect(record.fields[field], `${fixture.id}.${field}`).toEqual(expected[field]);
      }
      expect(record.vehicle_reg).toBe(expected.vehicle_reg?.slice(-4) ?? null);
      if (expected.vehicle_reg) expect(record.fields.vehicle_match_key).toMatch(/^[a-f0-9]{64}$/u);
      else expect(record.fields.vehicle_match_key ?? null).toBeNull();
      if (fixture.id === 'blurry-warranty') expect(record.member_id).toBeNull();
      else expect(record.member_id).not.toBeNull();
    }
    expect(records.rows.find((record) => record.external_id === 'lab-mom-hi')?.name).toBe('Savitri');
    expect(downloads).not.toContain('blurry-warranty');
    expect(externalCalls).toEqual([]);
    expect((await actionList()).actions.some((action) => action.kind === 'missing')).toBe(false);
    await reviewUncertainRecords();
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
    expect(feed.actions.every((action) => action.suggestedNextStep && action.translations.hi.title && action.translationStatus === 'template')).toBe(true);
    const persisted = await database.query<{ content: string }>(`
      SELECT to_jsonb(e)::text AS content FROM extractions e
      UNION ALL SELECT to_jsonb(c)::text FROM chunks c
      UNION ALL SELECT to_jsonb(i)::text FROM items i
      UNION ALL SELECT to_jsonb(a)::text FROM action_items a
      UNION ALL SELECT to_jsonb(l)::text FROM links l`);
    const allText = JSON.stringify(persisted.rows);
    expect(allText).not.toContain('NEVER_PERSIST_FULL_EMAIL_BODY');
    expect(allText).not.toContain('SH-2025-004321');
    // Fixture expectations describe transient extraction. Persisted identifiers,
    // evidence, source chunks and generated alerts may expose only the suffix.
    for (const plate of ['TS09AB1234', 'KA01CD5678']) {
      expect(allText).not.toContain(plate);
      expect(JSON.stringify(feed.actions)).not.toContain(plate);
    }
    expect(records.rows.find((record) => record.external_id === 'motor-self-overdue')?.fields.vehicle_match_key)
      .toBe(records.rows.find((record) => record.external_id === 'renewal-self-unpaid')?.fields.vehicle_match_key);
    expect((await database.query<{ maximum: number }>('SELECT max(length(email_excerpt))::int AS maximum FROM items')).rows[0]?.maximum).toBeLessThanOrEqual(1500);
    expect(await startSync()).toMatchObject({ enqueued: 0, unchanged: 8 });
    expect(extractionCalls).toBe(8); expect(externalCalls).toEqual([]);
    expect((await actionList()).actions.map((action) => action.id)).toEqual(feed.actions.map((action) => action.id));
    const reviewedInventory = await items();
    const report = {
      mode: 'rules-with-explicit-manual-review; OCR deliberately disabled in this integration test', evaluationDate: manifest.evaluationDate,
      externalServices: { google: 'fixture adapter', queue: 'in-memory job dispatch', ai: 'blocked; unexpected fetch calls rejected', database: 'real PostgreSQL via PGlite' },
      records: records.rows.map((record) => ({ fixture: record.external_id, member: record.name, status: record.status, fields: record.fields })),
      counts: { items: inventory.length, assigned: records.rows.filter((record) => record.member_id).length,
        automaticDone: inventory.filter((item) => item.status === 'done').length,
        needsReviewBefore: inventory.filter((item) => item.status === 'needs_review').length,
        needsReviewAfter: reviewedInventory.filter((item) => item.status === 'needs_review').length, links: links.rows.length,
        conflicts: links.rows.flatMap((link) => link.conflicts).length, gaps: feed.actions.filter((action) => action.kind === 'missing').length, actions: feed.total },
      actions: feed.actions.map((action) => ({ kind: action.kind, severity: action.severity, title: action.title, detail: action.detail, suggestedNextStep: action.suggestedNextStep, dueDate: action.dueDate, hindi: action.translations.hi })),
      accuracyReport: 'Run pnpm eval:extraction for actual local-rule field/type/person/review accuracy; human corrections are not scored as automated extraction.', failures: [],
      expectedReviewCases: ['blurry-warranty: OCR deliberately disabled in this integration test', 'renewal-self-unpaid: historical expiry does not establish a current expiry'], manualReviews: 2, outboundAiCalls: externalCalls.length,
    };
    const reportUrl = new URL('../../../.artifacts/phase2-demo-report.json', import.meta.url);
    await mkdir(fileURLToPath(new URL('.', reportUrl)), { recursive: true });
    await writeFile(reportUrl, JSON.stringify(report, null, 2) + '\n');
    console.log('Local-first synthetic demo:', JSON.stringify(report.counts), 'Two records explicitly reviewed; zero outbound AI requests.');
  });

  it('preserves corrections through modified-source reprocessing and protects other accounts', async () => {
    await startSync(); await drain(); await reviewUncertainRecords();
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
    expect(after.body).toMatchObject({ correctionVersion: 3, extraction: { fields: { expiry_date: '2026-12-20' }, manuallyCorrectedFields: ['expiry_date'] } });
    expect(after.body.item.reviewReasons).toContain('source_changed_after_manual_review');
    await request(server).patch(`/api/documents/${dad.id}/fields`).set(headers()).set('If-Match', '"3"').send({ reviewed: true }).expect(200);
    const origins = await database.query<{ origin: string }>('SELECT origin FROM chunks WHERE item_id=$1', [dad.id]);
    expect(origins.rows.every((chunk) => chunk.origin === 'correction')).toBe(true);
    const search = await request(server).get('/api/search/ask').query({ q: 'Star Health expiry' }).set(headers()).expect(200);
    expect(search.body.sources.length).toBeGreaterThan(0);
    expect(search.body.answer).toBe(search.body.sources.map((source: { quote: string }) => source.quote).join('\n\n'));
    expect(search.body).toMatchObject({ retrievalMode: 'lexical', answerMode: 'excerpts' });
    expect(externalCalls).toEqual([]);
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

  it('rejects a stale manual-review form after a source changes before the save', async () => {
    await startSync(); await drain();
    const scan = (await items()).find((item) => item.externalId === 'blurry-warranty')!;
    const original = await request(server).get(`/api/documents/${scan.id}`).set(headers()).expect(200);
    expect(original.headers.etag).toBe('"0"');
    modified.set('blurry-warranty', '2026-11-21T13:00:00.000Z');
    await startSync(); await drain();
    const current = await request(server).get(`/api/documents/${scan.id}`).set(headers()).expect(200);
    expect(current.headers.etag).toBe('"2"');
    await request(server).patch(`/api/documents/${scan.id}/fields`).set(headers()).set('If-Match', original.headers.etag)
      .send({ reviewed: true, doc_type: 'other', person_name: 'Akhil' }).expect(409);
    const unchanged = await request(server).get(`/api/documents/${scan.id}`).set(headers()).expect(200);
    expect(unchanged.body.item.status).toBe('needs_review');
    expect(unchanged.body.extraction.fields.person_name).toBeNull();
    await request(server).patch(`/api/documents/${scan.id}/fields`).set(headers()).set('If-Match', current.headers.etag)
      .send({ reviewed: true, doc_type: 'other', person_name: 'Akhil' }).expect(200);
    expect(externalCalls).toEqual([]);
  });

  it('exposes truthful privacy defaults and validates settings with authentication and CSRF', async () => {
    await request(server).get('/api/privacy/settings').expect(401);
    const defaults = await request(server).get('/api/privacy/settings').set(headers()).expect(200);
    expect(defaults.body).toMatchObject({ extractionMode: 'rules', localOnly: true, allowExternalAi: false,
      externalAiEffective: false, externalConfigured: false, storageMode: 'local', senderAllowlist: ['example.test'] });
    expect(JSON.stringify(defaults.body)).not.toContain(environment.JWT_SECRET);
    expect(defaults.body.disclosures.outbound.join(' ')).toContain('Google');
    await request(server).patch('/api/privacy/settings').set('Cookie', headers().Cookie)
      .send({ localOnly: false }).expect(403);
    await request(server).patch('/api/privacy/settings').set(headers()).send({ allowExternalAi: true }).expect(403);
    await request(server).patch('/api/privacy/settings').set(headers()).send({ senderAllowlist: ['*.example.test'] }).expect(400);
    await request(server).patch('/api/privacy/settings').set(headers()).send({ localOnly: false, allowExternalAi: true, externalAiEffective: true }).expect(400);
    await request(server).patch('/api/privacy/settings').set(headers())
      .send({ localOnly: false, allowExternalAi: true }).expect(403);
    const local = await request(server).patch('/api/privacy/settings').set(headers()).send({ localOnly: true }).expect(200);
    expect(local.body).toMatchObject({ localOnly: true, allowExternalAi: false, externalAiEffective: false });
    expect((await request(server).get('/api/privacy/audit').set(headers()).expect(200)).body).toEqual({ entries: [] });
    expect(externalCalls).toEqual([]);
  });

  it('uses sender allow-lists for triage and permits an explicit revision-bound retry after settings change', async () => {
    await request(server).patch('/api/privacy/settings').set(headers()).send({ senderAllowlist: [] }).expect(200);
    await startSync(); await drain();
    const receipt = (await items()).find((item) => item.externalId === 'receipt-dad')!;
    expect(receipt).toMatchObject({ status: 'needs_review', reviewReasons: expect.arrayContaining(['sender_not_allowlisted']) });
    expect((await actionList()).actions.some((action) => action.kind === 'missing')).toBe(false);
    const state = (await request(server).get(`/api/privacy/documents/${receipt.id}`).set(headers()).expect(200)).body;
    const stranger = await account();
    await request(server).get(`/api/privacy/documents/${receipt.id}`).set(headers(stranger)).expect(404);
    await request(server).post(`/api/documents/${receipt.id}/reprocess`).set(headers(stranger))
      .send({ contentVersion: state.contentVersion, correctionVersion: state.correctionVersion }).expect(404);
    await request(server).patch('/api/privacy/settings').set(headers()).send({ senderAllowlist: ['example.test'] }).expect(200);
    await request(server).post(`/api/documents/${receipt.id}/reprocess`).set(headers())
      .send({ contentVersion: 'obsolete', correctionVersion: state.correctionVersion }).expect(409);
    await request(server).post(`/api/documents/${receipt.id}/reprocess`).set(headers())
      .send({ contentVersion: state.contentVersion, correctionVersion: state.correctionVersion }).expect(202);
    await request(server).post(`/api/documents/${receipt.id}/reprocess`).set(headers())
      .send({ contentVersion: state.contentVersion, correctionVersion: state.correctionVersion }).expect(409);
    await drain();
    expect((await items()).find((item) => item.id === receipt.id)).toMatchObject({ status: 'done', reviewReasons: [] });
    const refreshed = await request(server).get(`/api/documents/${receipt.id}`).set(headers()).expect(200);
    expect(refreshed.body.correctionVersion).toBe(state.correctionVersion + 1);
    await request(server).patch(`/api/documents/${receipt.id}/fields`).set(headers()).set('If-Match', `"${state.correctionVersion}"`)
      .send({ reviewed: true }).expect(409);
    expect(externalCalls).toEqual([]);
  });

  it('learns a verified label through HTTP, applies a fresh value to another source, and stops after deletion', async () => {
    const source = await readFile(new URL('sources/renewal-dad.txt', fixtureRoot), 'utf8');
    const teaching = source.replace('Our renewal record shows policy expiry date: 20th Dec 2026.', 'Cover checkpoint: 20th Dec 2026');
    expect(teaching).not.toBe(source);
    contentOverrides.set('renewal-dad', teaching);
    await startSync(); await drain();
    const mentor = (await items()).find((item) => item.externalId === 'renewal-dad')!;
    const before = await request(server).get(`/api/documents/${mentor.id}`).set(headers()).expect(200);
    expect(before.body.extraction.fields.expiry_date).toBeNull();
    await request(server).patch(`/api/documents/${mentor.id}/fields`).set(headers()).set('If-Match', before.headers.etag)
      .send({ expiry_date: '2026-12-20', reviewed: true, learn: [{ field: 'expiry_date', label: 'Cover checkpoint' }] }).expect(200);
    const rules = (await request(server).get('/api/correction-rules').set(headers()).expect(200)).body.rules;
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ field: 'expiry_date', label: 'Cover checkpoint', scopeType: 'provider', scopeKey: 'star health', supportCount: 1 });
    expect(JSON.stringify(rules)).not.toContain('2026-12-20');
    extraFixtures.push({ ...manifest.cases.find((entry) => entry.id === 'renewal-dad')!, id: 'fresh-provider-notice', title: 'New synthetic renewal notice' });
    contentOverrides.set('fresh-provider-notice', teaching.replace('20th Dec 2026', '28th Dec 2026'));
    expect(await startSync()).toMatchObject({ enqueued: 1 }); await drain();
    const follower = (await items()).find((item) => item.externalId === 'fresh-provider-notice')!;
    const applied = await request(server).get(`/api/documents/${follower.id}`).set(headers()).expect(200);
    expect(applied.body.extraction.fields.expiry_date).toBe('2026-12-28');
    expect(applied.body.extraction.fields.expiry_date).not.toBe('2026-12-20');
    expect(applied.body.extraction.fields.processing.appliedRuleIds).toEqual([rules[0].id]);
    console.log('CORRECTION MOMENT — synthetic records through the real HTTP correction API');
    console.log(`1. First notice expiry: ${before.body.extraction.fields.expiry_date ?? 'unknown'}. Confirm the source date: 20/12/2026.`);
    console.log(`2. Learn the label "${rules[0].label}" for ${rules[0].scopeKey}; the rule stores no literal date.`);
    console.log(`3. Next notice from the same sender: ${applied.body.extraction.fields.expiry_date}. Expected: 2026-12-28; the new date was read from that notice.`);
    const audit = (await request(server).get('/api/correction-rules/audit').set(headers()).expect(200)).body.entries;
    expect(audit.some((entry: { event: string }) => entry.event === 'applied')).toBe(true);
    const stranger = await account();
    await request(server).delete(`/api/correction-rules/${rules[0].id}`).set(headers(stranger)).expect(404);
    await request(server).delete(`/api/correction-rules/${rules[0].id}`).set(headers()).expect(204);
    await request(server).post(`/api/documents/${follower.id}/reprocess`).set(headers())
      .send({ contentVersion: applied.body.contentVersion, correctionVersion: applied.body.correctionVersion }).expect(202);
    await drain();
    const removed = await request(server).get(`/api/documents/${follower.id}`).set(headers()).expect(200);
    expect(removed.body.extraction.fields.expiry_date).toBeNull();
    expect(removed.body.extraction.fields.processing.appliedRuleIds).toEqual([]);
    console.log(`4. Delete the learned rule and reprocess: the unrecognized expiry returns to unknown. Outbound AI requests: ${externalCalls.length}.`);
    const deleted = (await request(server).get('/api/correction-rules/audit').set(headers()).expect(200)).body.entries;
    expect(deleted.some((entry: { event: string; ruleId: string | null }) => entry.event === 'deleted' && entry.ruleId === null)).toBe(true);
    expect(externalCalls).toEqual([]);
  });

  it('renders all four file-backed drafts from owned linked records without external AI', async () => {
    await startSync(); await drain();
    const currentItems = await items();
    const receipt = currentItems.find((item) => item.externalId === 'receipt-dad')!;
    const policy = currentItems.find((item) => item.externalId === 'health-dad')!;
    const notice = currentItems.find((item) => item.externalId === 'renewal-dad')!;
    // A contact must be present in retained source content, never invented from
    // the provider's display name. The existing extraction/links remain intact.
    await database.query('UPDATE items SET email_excerpt=$2 WHERE id=$1 AND user_id=$3',
      [notice.id, 'Provider contact: renewals@starhealth.in', owner.id]);
    await request(server).get('/api/documents/drafts/languages').expect(401);
    const catalogue = await request(server).get('/api/documents/drafts/languages').set(headers()).expect(200);
    expect(catalogue.body.languages).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'en' }), expect.objectContaining({ code: 'hi', reviewStatus: 'draft' }),
    ]));
    let draft: DocumentDraft | undefined;
    for (const kind of ['renewal_email', 'checklist', 'parent_message', 'payment_note']) for (const language of ['en', 'hi']) {
      const response = await request(server).get(`/api/documents/${receipt.id}/drafts?kind=${kind}&language=${language}`).set(headers()).expect(200);
      expect(response.body).toMatchObject({ generation: 'template', kind, language, reviewRequired: true });
      expect(response.body.sourceItemIds).toEqual(expect.arrayContaining([receipt.id, policy.id, notice.id]));
      expect(response.body.fieldSources.last_premium).toEqual([receipt.id]);
      expect(response.body.fieldSources.payment_amount).toEqual([notice.id]);
      expect(response.body.sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ itemId: policy.id, externalLink: policy.externalLink }),
        expect.objectContaining({ itemId: receipt.id, externalLink: receipt.externalLink }),
      ]));
      if (kind !== 'parent_message') expect(response.body.text).toContain('••••4321');
      if (kind === 'renewal_email') {
        expect(response.body.recipient).toBe('renewals@starhealth.in');
        expect(response.body.fieldSources.provider_contact).toEqual([notice.id]);
        expect(response.body.text).toContain('18,000');
        expect(response.body.missingFields).toContain('expiry_date');
      }
      if (kind === 'payment_note') expect(response.body.text).toContain('18,420');
      if (kind === 'parent_message') expect(response.body.text).not.toContain('\n');
      expect(response.body).not.toHaveProperty('protectedValues');
      expect(response.body.contextVersion).toMatch(/^[a-f0-9]{64}$/);
      expect(response.body.warnings.length).toBeGreaterThan(0);
      draft = response.body;
    }
    await request(server).get(`/api/documents/${receipt.id}/drafts?kind=send_email`).set(headers()).expect(400);
    await request(server).get(`/api/documents/${receipt.id}/drafts?language=not-installed`).set(headers()).expect(400);
    const stranger = await account();
    await request(server).get(`/api/documents/${receipt.id}/drafts`).set(headers(stranger)).expect(404);

    // A linked-source revision invalidates the draft even though the opened
    // receipt itself did not change; stale linked data cannot fill its slots.
    await database.query("UPDATE items SET content_version='changed-notice',status='pending' WHERE id=$1 AND user_id=$2", [notice.id, owner.id]);
    const fresh = await request(server).get(`/api/documents/${receipt.id}/drafts?kind=payment_note&language=hi`).set(headers()).expect(200);
    expect(fresh.body.contextVersion).not.toBe(draft!.contextVersion);
    expect(fresh.body.text).not.toContain('18,420');
    expect(fresh.body.fieldSources.payment_amount ?? []).not.toContain(notice.id);

    await request(server).post(`/api/documents/${receipt.id}/drafts/polish`).set(headers())
      .send({ kind: 'renewal_email', language: 'en', contentVersion: draft!.contentVersion, correctionVersion: draft!.correctionVersion }).expect(403);
    await request(server).post('/api/privacy/approvals').set(headers())
      .send({ itemId: receipt.id, purpose: 'draft_polish', contentVersion: draft!.contentVersion, correctionVersion: draft!.correctionVersion }).expect(403);
    expect((await request(server).get('/api/privacy/audit').set(headers()).expect(200)).body.entries).toEqual([]);
    expect(externalCalls).toEqual([]);
  });

  it('does not reuse a previous human confirmation for newly extracted fields', async () => {
    await startSync(); await drain();
    const dad = (await items()).find((item) => item.externalId === 'health-dad')!;
    const first = await request(server).get(`/api/documents/${dad.id}`).set(headers()).expect(200);
    const confirmed = await request(server).patch(`/api/documents/${dad.id}/fields`).set(headers()).set('If-Match', first.headers.etag)
      .send({ reviewed: true }).expect(200);
    expect(confirmed.body.extraction.fields.confidence).toBe(1);
    expect(confirmed.body.item.status).toBe('done');
    await request(server).post(`/api/documents/${dad.id}/reprocess`).set(headers())
      .send({ contentVersion: confirmed.body.contentVersion, correctionVersion: confirmed.body.correctionVersion }).expect(202);
    await drain();
    const reprocessed = await request(server).get(`/api/documents/${dad.id}`).set(headers()).expect(200);
    expect(reprocessed.body.item.status).toBe('needs_review');
    expect(reprocessed.body.item.reviewReasons).toContain('manual_review_needs_reconfirmation');
    expect(reprocessed.body.extraction.fields.confidence).toBeLessThan(1);
    expect(reprocessed.body.extraction.manuallyCorrectedFields).not.toContain('confidence');
    await request(server).patch(`/api/documents/${dad.id}/fields`).set(headers()).set('If-Match', reprocessed.headers.etag)
      .send({ reviewed: true }).expect(200);
    expect(externalCalls).toEqual([]);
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
