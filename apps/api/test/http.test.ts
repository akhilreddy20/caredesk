import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveFilesResponse, FamilyMember, GmailPreviewResponse, ItemsResponse, Source, SyncResponse, User } from '@caredesk/shared';
import { evaluationReportSchema } from '@caredesk/shared';
import type { AuthService as AuthServiceType } from '../src/auth/auth.service';

// Load the actual tsc output, which carries constructor injection metadata. The
// root test command builds shared + API first. Only external Google responses,
// the PostgreSQL transport, and Redis readiness are substituted in this suite.
const requireCompiled = createRequire(import.meta.url);
const origin = 'http://localhost:5173';
const apiOrigin = 'http://localhost:3001';
const environment = {
  NODE_ENV: 'test',
  PORT: '3001',
  WEB_ORIGIN: origin,
  API_ORIGIN: apiOrigin,
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/caredesk_test',
  DATABASE_SSL_MODE: 'disable',
  DATABASE_SSL_CA: '',
  REDIS_URL: 'redis://127.0.0.1:6379',
  GOOGLE_CLIENT_ID: 'synthetic-http-test.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'synthetic-http-test-secret',
  GOOGLE_REDIRECT_URI: `${apiOrigin}/api/auth/google/callback`,
  JWT_SECRET: randomBytes(48).toString('base64url'),
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  COOKIE_SECURE: 'false',
  SESSION_TTL_SECONDS: '3600',
  GOOGLE_DOWNLOAD_MAX_BYTES: '20971520',
};
const previousEnvironment = new Map<string, string | undefined>();

interface TestSession { id: string; email: string; token: string; csrf: string }
interface PgResult<Row> { rows: Row[]; rowCount: number }
interface QueryClient {
  query<Row>(sql: string, params?: unknown[]): Promise<PgResult<Row>>;
}

let database: PGlite;
let app: INestApplication;
let server: Server;
let auth: AuthServiceType;
let owner: TestSession;

const drive = {
  getFolder: vi.fn(async (_userId: string, folderId: string) => ({
    id: folderId, name: 'Family papers', webViewLink: `https://drive.google.com/drive/folders/${folderId}`,
  })),
  listFolders: vi.fn(async () => ({
    folders: [{ id: 'family-folder', name: 'Family papers', webViewLink: 'https://drive.google.com/drive/folders/family-folder' }],
  })),
  listFiles: vi.fn(async (_userId: string, options: { pageToken?: string }): Promise<DriveFilesResponse> => {
    if (options.pageToken === 'provider-page-2') {
      return { files: [{
        id: 'drive-lab-report', name: 'Lab report.pdf', mimeType: 'application/pdf',
        modifiedTime: '2026-11-18T10:00:00.000Z', webViewLink: 'https://drive.google.com/file/d/drive-lab-report/view',
      }] };
    }
    return {
      files: [{
        id: 'drive-aadhaar', name: 'Aadhaar_1234_5678_9012.pdf', mimeType: 'application/pdf',
        modifiedTime: '2026-11-20T10:00:00.000Z', webViewLink: 'https://drive.google.com/file/d/drive-aadhaar/view',
      }],
      nextPageToken: 'provider-page-2',
    };
  }),
  downloadFile: vi.fn(async () => { throw new Error('A metadata preview must not download file bytes.'); }),
};

const gmail = {
  listLabels: vi.fn(async () => ({ labels: [{ id: 'Label_family', name: 'Family paperwork' }] })),
  validateLabel: vi.fn(async () => undefined),
  previewMessages: vi.fn(async (): Promise<GmailPreviewResponse> => ({
    messages: [{
      id: '18abcd1234', threadId: '18abcd1234', title: 'Policy no: LIC-987654321 premium receipt',
      from: 'receipts@example.test', receivedAt: '2026-11-19T09:30:00.000Z',
      externalLink: 'https://mail.google.com/mail/u/0/#all/18abcd1234',
    }],
    resultSizeEstimate: 1,
  })),
  fetchMessageText: vi.fn(async () => { throw new Error('A metadata preview must not fetch message bodies.'); }),
};

function sessionHeaders(session: TestSession): Record<string, string> {
  return {
    Cookie: `caredesk_session=${session.token}; caredesk_csrf=${session.csrf}`,
    'X-CSRF-Token': session.csrf,
    Origin: origin,
  };
}

async function createSession(): Promise<TestSession> {
  const subject = randomUUID();
  const email = `${subject}@example.test`;
  const result = await database.query<{ id: string }>(
    'INSERT INTO users (email, google_id, refresh_token_encrypted) VALUES ($1, $2, $3) RETURNING id',
    [email, subject, 'synthetic-ciphertext-not-a-real-token'],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('Test account was not created.');
  return { id, email, ...await auth.createSession(id) };
}

async function selectDrive(session = owner): Promise<Source> {
  const response = await request(server).post('/api/sources/drive').set(sessionHeaders(session))
    .send({ folderId: 'family-folder' }).expect(201);
  return response.body as Source;
}

async function selectGmail(session = owner): Promise<Source> {
  const response = await request(server).post('/api/sources/gmail').set(sessionHeaders(session))
    .send({ query: 'subject:policy newer_than:2y', labelId: 'Label_family' }).expect(201);
  return response.body as Source;
}

async function syncSource(source: Source, pageToken?: string, session = owner): Promise<SyncResponse> {
  const response = await request(server).post(`/api/sources/${source.id}/sync`).set(sessionHeaders(session))
    .send(pageToken ? { pageToken } : {}).expect(201);
  return response.body as SyncResponse;
}

beforeAll(async () => {
  for (const [key, value] of Object.entries(environment)) {
    previousEnvironment.set(key, process.env[key]);
    process.env[key] = value;
  }
  database = new PGlite({ extensions: { vector } });
  for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql', '0004_local_first_privacy.sql']) {
    const sql = await readFile(new URL(`../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
    await database.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  }
  await database.exec('SET search_path=public,extensions,pg_catalog');

  const databaseAdapter = {
    async query<Row>(statement: string, params: unknown[] = []): Promise<PgResult<Row>> {
      const result = await database.query<Row>(statement, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    },
    async withTransaction<Result>(operation: (client: QueryClient) => Promise<Result>): Promise<Result> {
      return database.transaction(async (transaction) => operation({
        async query<Row>(statement: string, params: unknown[] = []): Promise<PgResult<Row>> {
          const result = await transaction.query<Row>(statement, params);
          return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
        },
      }));
    },
  };

  const { AppModule } = requireCompiled('../dist/app.module.js') as typeof import('../src/app.module');
  const { DatabaseService } = requireCompiled('../dist/common/database.service.js') as typeof import('../src/common/database.service');
  const { QueueService } = requireCompiled('../dist/common/queue.service.js') as typeof import('../src/common/queue.service');
  const { DriveService } = requireCompiled('../dist/drive/drive.service.js') as typeof import('../src/drive/drive.service');
  const { GmailService } = requireCompiled('../dist/gmail/gmail.service.js') as typeof import('../src/gmail/gmail.service');
  const { AuthService } = requireCompiled('../dist/auth/auth.service.js') as typeof import('../src/auth/auth.service');
  const { configureApp } = requireCompiled('../dist/common/configure-app.js') as typeof import('../src/common/configure-app');

  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DatabaseService).useValue(databaseAdapter)
    .overrideProvider(QueueService).useValue({ isReady: async () => true, removeUserJobs: async () => undefined })
    .overrideProvider(DriveService).useValue(drive)
    .overrideProvider(GmailService).useValue(gmail)
    .compile();
  app = module.createNestApplication();
  app.useLogger(false);
  configureApp(app);
  await app.init();
  server = app.getHttpServer() as Server;
  auth = app.get(AuthService);
});

beforeEach(async () => {
  await database.exec('TRUNCATE TABLE public.users CASCADE;');
  vi.clearAllMocks();
  owner = await createSession();
});

afterAll(async () => {
  await app?.close();
  await database?.close();
  for (const [key, value] of previousEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('real Nest HTTP application with isolated external services', () => {
  it('serves health, protects private routes, and never exposes stored credentials from getMe', async () => {
    const health = await request(server).get('/health').expect(200);
    expect(health.body).toEqual({ status: 'ok', phase: 2, processingMode: 'rules', networkPolicy: 'google-apis-and-configured-storage-only',
      externalAi: { configured: false, serverBlocked: true, requiresUserConsent: false, requiresDocumentApproval: false, available: false }, database: 'ok', redis: 'ok' });
    expect(health.headers['cache-control']).toBe('no-store');
    await request(server).get('/api/users/me').expect(401);
    await request(server).get('/api/items').expect(401);

    const response = await request(server).get('/api/users/me').set(sessionHeaders(owner)).expect(200);
    const me = response.body as User;
    expect(me).toMatchObject({ id: owner.id, email: owner.email, language: 'en' });
    expect(Object.keys(me).sort()).toEqual(['createdAt', 'email', 'id', 'language']);
    expect(response.text).not.toContain('synthetic-ciphertext');
  });

  it('starts Google read-only OAuth with a protected flow cookie and rejects a callback lacking state', async () => {
    const response = await request(server).get('/api/auth/google').expect(302);
    const location = new URL(String(response.headers['location']));
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('scope')?.split(' ')).toEqual([
      'openid', 'email', 'profile',
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/gmail.readonly',
    ]);
    expect(location.searchParams.get('access_type')).toBe('offline');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('state')).toBeTruthy();
    expect(location.searchParams.get('nonce')).toBeTruthy();
    const cookies = response.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((cookie) => cookie.startsWith('caredesk_oauth=') && cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax'))).toBe(true);
    const callback = await request(server).get('/api/auth/google/callback?code=unused-synthetic-code').expect(302);
    expect(callback.headers['location']).toBe(`${origin}/?error=oauth_state`);
  });

  it('validates family DTOs and saves, edits and deletes Unicode family members', async () => {
    const input = { name: 'Ramesh', relation: 'father', aliases: ['Ramesh K.', 'K Ramesh', 'रमेश'], dateOfBirth: '1964-02-29' };
    await request(server).post('/api/family').set(sessionHeaders(owner))
      .send({ ...input, userId: randomUUID() }).expect(400);
    await request(server).post('/api/family').set(sessionHeaders(owner))
      .send({ ...input, dateOfBirth: '1963-02-29' }).expect(400);
    const created = await request(server).post('/api/family').set(sessionHeaders(owner)).send(input).expect(201);
    const member = created.body as FamilyMember;
    expect(member).toMatchObject({ userId: owner.id, name: 'Ramesh', aliases: input.aliases, dateOfBirth: '1964-02-29' });
    const updated = await request(server).post('/api/family').set(sessionHeaders(owner))
      .send({ ...input, id: member.id, name: 'Ramesh Kumar', aliases: ['रमेश कुमार'] }).expect(201);
    expect((updated.body as FamilyMember).aliases).toEqual(['रमेश कुमार']);
    const list = await request(server).get('/api/family').set(sessionHeaders(owner)).expect(200);
    expect((list.body as FamilyMember[]).map((entry) => entry.name)).toEqual(['Ramesh Kumar']);
    await request(server).delete(`/api/family/${member.id}`).set(sessionHeaders(owner)).expect(204);
    const empty = await request(server).get('/api/family').set(sessionHeaders(owner)).expect(200);
    expect(empty.body).toEqual([]);
  });

  it('rejects missing CSRF, cross-origin mutations, and tampered sessions before writes', async () => {
    const input = { name: 'Mom', relation: 'mother', aliases: [] };
    await request(server).post('/api/family').set('Cookie', `caredesk_session=${owner.token}`).send(input).expect(403);
    await request(server).post('/api/family').set(sessionHeaders(owner)).set('Origin', 'https://untrusted.example')
      .send(input).expect(403);
    await request(server).get('/api/users/me').set('Cookie', 'caredesk_session=invalid-session').expect(401);
    const rows = await database.query('SELECT id FROM family_members');
    expect(rows.rows).toEqual([]);
  });

  it('saves Drive and Gmail selections, inventories only masked pending metadata and paginates results', async () => {
    const driveSource = await selectDrive();
    const gmailSource = await selectGmail();
    expect(gmail.validateLabel).toHaveBeenCalledWith(owner.id, 'Label_family');
    const firstDrive = await syncSource(driveSource);
    expect(firstDrive.items).toHaveLength(1);
    expect(firstDrive.nextPageToken).toBeTruthy();
    expect(firstDrive.nextPageToken).not.toBe('provider-page-2');
    await syncSource(gmailSource);
    const listing = await request(server).get('/api/items?pageSize=1').set(sessionHeaders(owner)).expect(200);
    const firstPage = listing.body as ItemsResponse;
    expect(firstPage).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(firstPage.items).toHaveLength(1);
    const pageTwo = await request(server).get('/api/items?pageSize=1&page=2').set(sessionHeaders(owner)).expect(200);
    expect((pageTwo.body as ItemsResponse).items[0]?.id).not.toBe(firstPage.items[0]?.id);
    const all = await request(server).get('/api/items').set(sessionHeaders(owner)).expect(200);
    const items = (all.body as ItemsResponse).items;
    expect(items.map((item) => item.sourceType).sort()).toEqual(['drive', 'gmail']);
    expect(items.every((item) => item.status === 'pending')).toBe(true);
    expect(items.find((item) => item.sourceType === 'drive')?.title).toContain('9012');
    expect(items.find((item) => item.sourceType === 'gmail')?.title).toContain('4321');
    expect(all.text).not.toContain('1234_5678_9012');
    expect(all.text).not.toContain('987654321');
    const persisted = await database.query<{ title: string }>('SELECT title FROM items ORDER BY source_type');
    expect(JSON.stringify(persisted.rows)).not.toContain('1234_5678_9012');
    expect(JSON.stringify(persisted.rows)).not.toContain('987654321');

    const moreDrive = await syncSource(driveSource, firstDrive.nextPageToken);
    expect(moreDrive.items[0]?.externalId).toBe('drive-lab-report');
    const filtered = await request(server).get('/api/items?sourceType=drive').set(sessionHeaders(owner)).expect(200);
    expect((filtered.body as ItemsResponse).total).toBe(2);
    const refreshed = await syncSource(driveSource);
    expect(refreshed.items[0]?.id).toBe(firstDrive.items[0]?.id);
    const freshList = await request(server).get('/api/items').set(sessionHeaders(owner)).expect(200);
    // A single refreshed preview page cannot erase previously loaded/processed rows.
    expect((freshList.body as ItemsResponse).total).toBe(3);
    expect(drive.downloadFile).not.toHaveBeenCalled();
    expect(gmail.fetchMessageText).not.toHaveBeenCalled();
    expect((await database.query('SELECT id FROM extractions')).rows).toEqual([]);
    expect((await database.query('SELECT id FROM chunks')).rows).toEqual([]);
  });

  it('previews available folders, labels and Gmail matches without persisting inventory', async () => {
    const folders = await request(server).get('/api/drive/folders').set(sessionHeaders(owner)).expect(200);
    expect(folders.body).toEqual({ folders: [{ id: 'family-folder', name: 'Family papers', webViewLink: 'https://drive.google.com/drive/folders/family-folder' }] });
    const labels = await request(server).get('/api/gmail/labels').set(sessionHeaders(owner)).expect(200);
    expect(labels.body).toEqual({ labels: [{ id: 'Label_family', name: 'Family paperwork' }] });
    const preview = await request(server).get('/api/gmail/preview').query({ query: 'subject:policy', labelId: 'Label_family' })
      .set(sessionHeaders(owner)).expect(200);
    expect((preview.body as GmailPreviewResponse).messages).toHaveLength(1);
    expect((await database.query('SELECT id FROM sources')).rows).toEqual([]);
    expect((await database.query('SELECT id FROM items')).rows).toEqual([]);
  });

  it('enforces account ownership for family mutations, source sync and saved inventory', async () => {
    const other = await createSession();
    const created = await request(server).post('/api/family').set(sessionHeaders(owner))
      .send({ name: 'Dad', relation: 'father', aliases: [] }).expect(201);
    const member = created.body as FamilyMember;
    const source = await selectDrive();
    await syncSource(source);

    await request(server).post('/api/family').set(sessionHeaders(other))
      .send({ id: member.id, name: 'Unauthorized edit', relation: 'father', aliases: [] }).expect(404);
    await request(server).delete(`/api/family/${member.id}`).set(sessionHeaders(other)).expect(404);
    await request(server).post(`/api/sources/${source.id}/sync`).set(sessionHeaders(other)).send({}).expect(404);
    const family = await request(server).get('/api/family').set(sessionHeaders(other)).expect(200);
    expect(family.body).toEqual([]);
    const sources = await request(server).get('/api/sources').set(sessionHeaders(other)).expect(200);
    expect(sources.body).toEqual([]);
    const inventory = await request(server).get('/api/items').set(sessionHeaders(other)).expect(200);
    expect((inventory.body as ItemsResponse).total).toBe(0);
  });

  it('serves the guarded synthetic evaluation snapshot only to authenticated users', async () => {
    await request(server).get('/api/evaluation/report').expect(401);
    const response = await request(server).get('/api/evaluation/report').set(sessionHeaders(owner)).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.status).toBe('available');
    const report = evaluationReportSchema.parse(response.body.report);
    expect(report.comparison.map(entry => entry.mode)).toEqual(['generic', 'profiles', 'corrected']);
    expect(report.comparison.every(entry => entry.fieldAccuracy.total === report.documentCount * report.fieldCount)).toBe(true);
    expect(report.aiTransfer).toEqual({ bytes: 0, scope: 'this_fixture_run', networkAttempts: 0, guardInstalled: true });
    expect((await database.query('SELECT id FROM items')).rows).toEqual([]);
  });

  it('persists language preference and clears cookies plus all owned data on account deletion', async () => {
    await request(server).patch('/api/users/me').set(sessionHeaders(owner)).send({ language: 'hi' }).expect(200);
    const me = await request(server).get('/api/users/me').set(sessionHeaders(owner)).expect(200);
    expect((me.body as User).language).toBe('hi');
    await request(server).patch('/api/users/me').set(sessionHeaders(owner)).send({ language: 'invalid' }).expect(400);
    await request(server).post('/api/family').set(sessionHeaders(owner))
      .send({ name: 'माँ', relation: 'mother', aliases: ['Mom'] }).expect(201);
    const source = await selectDrive();
    await syncSource(source);

    const deleted = await request(server).delete('/api/users/me').set(sessionHeaders(owner)).expect(204);
    const cookies = deleted.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((cookie) => cookie.startsWith('caredesk_session=;') && cookie.includes('Expires=Thu, 01 Jan 1970'))).toBe(true);
    expect(cookies.some((cookie) => cookie.startsWith('caredesk_csrf=;'))).toBe(true);
    await request(server).get('/api/users/me').set(sessionHeaders(owner)).expect(401);
    for (const table of ['users', 'family_members', 'sources', 'items', 'extractions', 'chunks', 'links', 'action_items', 'notifications']) {
      const result = await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
      expect(result.rows[0]?.count, table).toBe(0);
    }
  });
});
