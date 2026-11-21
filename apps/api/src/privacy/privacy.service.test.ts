import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ConfigService } from '@nestjs/config';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import type { DatabaseService } from '../common/database.service';
import { PrivacyService } from './privacy.service';
import { ExternalAiGateway } from './external-ai.gateway';
import { RedactorService, type RedactedText } from './redactor.service';
import type { AiDocumentContext, AiDispatchMetadata } from './privacy.types';

describe('privacy consent, revision approval and audited external boundary', () => {
  let database: PGlite;
  let privacy: PrivacyService;
  let config: ConfigService;
  let redactor: RedactorService;
  let gateway: ExternalAiGateway;
  let owner: string;
  let context: AiDocumentContext;
  let payload: RedactedText;
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  const trace: string[] = [];
  let transactionCount = 0;
  let beforeTransaction: ((count: number) => Promise<void>) | undefined;

  beforeAll(async () => {
    database = new PGlite({ extensions: { vector } });
    await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
    for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql', '0004_local_first_privacy.sql']) {
      await database.exec(`BEGIN;\n${await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8')}\nCOMMIT;`);
    }
  });
  afterAll(async () => { await database?.close(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  beforeEach(async () => {
    await database.exec('DELETE FROM users;');
    owner = randomUUID();
    const source = randomUUID();
    const itemId = randomUUID();
    trace.length = 0; transactionCount = 0; beforeTransaction = undefined;
    await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1::uuid,$2,$1::text,$3)', [owner, `${owner}@example.test`, 'encrypted-synthetic']);
    await database.query("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive')", [source, owner]);
    await database.query(`INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,external_link,content_version,processed_version,status)
      VALUES($1,$2,$3,'synthetic','drive','Private document','application/pdf','https://drive.google.com/file/d/synthetic/view','v1','v1','needs_review')`, [itemId, owner, source]);
    await database.query("INSERT INTO family_members(user_id,name,relation,aliases) VALUES($1,'Ramesh Kumar','father',ARRAY['रमेश','Ramesh K.'])", [owner]);
    context = { userId: owner, itemId, contentVersion: 'v1', correctionVersion: 0 };
    config = new ConfigService({ EXTRACTION_MODE: 'hybrid', LOCAL_ONLY_MODE: false, EXTERNAL_AI_API_KEY: 'synthetic-never-real',
      EXTERNAL_AI_MODEL: 'synthetic-model', DATABASE_URL: 'postgres://local:local@127.0.0.1:5432/caredesk', REDIS_URL: 'redis://127.0.0.1:6379' });
    const adapter = {
      async query(sql: string, values: unknown[] = []) {
        trace.push(sql);
        const result = await database.query(sql, values);
        return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
      },
      async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
        transactionCount += 1;
        if (beforeTransaction) await beforeTransaction(transactionCount);
        const result = await database.transaction((transaction) => work({
          async query(sql: string, values: unknown[] = []) {
            trace.push(sql);
            const result = await transaction.query(sql, values);
            return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
          },
        } as unknown as PoolClient));
        trace.push('COMMITTED');
        return result;
      },
    };
    privacy = new PrivacyService(adapter as unknown as DatabaseService, config);
    redactor = new RedactorService();
    gateway = new ExternalAiGateway(config, privacy, redactor);
    payload = redactor.redact('Name: Ramesh Kumar\nPolicy number: LIC-123456789\nExpiry date: 14/12/2026');
    fetchSpy = vi.fn<typeof fetch>().mockImplementation(async () => {
      trace.push('FETCH');
      return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"doc_type":"other"}' }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  async function optIn() { return privacy.updateSettings(owner, { localOnly: false, allowExternalAi: true }); }
  async function approve(purpose: 'extraction' | 'draft_polish' = 'extraction') {
    return privacy.createApproval(owner, { itemId: context.itemId, purpose, contentVersion: context.contentVersion, correctionVersion: context.correctionVersion });
  }
  function metadata(purpose: 'extraction' | 'draft_polish' = 'extraction'): AiDispatchMetadata {
    return { purpose, provider: 'anthropic', model: 'synthetic-model', payloadSha256: createHash('sha256').update(payload.text).digest('hex'), payloadBytes: Buffer.byteLength(payload.text) };
  }

  it('defaults every new or upgraded account to external-off/local-only and discloses storage separately', async () => {
    expect(await privacy.getSettings(owner)).toMatchObject({ localOnly: true, allowExternalAi: false, globalLocalOnly: false,
      extractionMode: 'hybrid', externalAiEffective: false, storageMode: 'local' });
    config.set('DATABASE_URL', 'postgres://owner:private-secret@remote.example.test:5432/postgres');
    const result = await privacy.getSettings(owner);
    expect(result).toMatchObject({ databaseLocation: 'remote', storageMode: 'remote' });
    expect(JSON.stringify(result)).not.toMatch(/private-secret|synthetic-never-real/);
    await expect(gateway.extract(context, payload)).rejects.toThrow('blocked');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await privacy.getAudit(owner)).entries).toEqual([]);
  });

  it('validates opt-in and exact sender domains, and obtains only owned family names', async () => {
    await expect(privacy.updateSettings(owner, { allowExternalAi: true })).rejects.toThrow('Local-only');
    await expect(privacy.updateSettings(owner, { senderAllowlist: ['*.example.test'] })).rejects.toThrow('Invalid privacy');
    await expect(privacy.updateSettings(owner, { userId: randomUUID(), allowExternalAi: true })).rejects.toThrow('Invalid privacy');
    const settings = await privacy.updateSettings(owner, { localOnly: false, allowExternalAi: true, senderAllowlist: ['EXAMPLE.TEST', 'example.test'] });
    expect(settings.externalAiEffective).toBe(true);
    expect(settings.senderAllowlist).toEqual(['example.test']);
    expect(await privacy.getSenderAllowlist(owner)).toEqual(['example.test']);
    expect(await privacy.getKnownNames(owner)).toEqual(['Ramesh Kumar', 'रमेश', 'Ramesh K.']);
  });

  it('requires both user consent and a fresh document/purpose approval', async () => {
    await expect(approve()).rejects.toThrow('blocked');
    await optIn();
    await expect(gateway.extract(context, payload)).rejects.toThrow('one-time');
    await approve('draft_polish');
    await expect(gateway.extract(context, payload)).rejects.toThrow('one-time');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends only branded redacted text once and commits an audit before fetch starts', async () => {
    await optIn(); await approve(); trace.length = 0;
    expect(await gateway.extract(context, payload)).toEqual({ doc_type: 'other' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, options] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
    const body = String(options?.body);
    expect(body).not.toMatch(/Ramesh|LIC-123456789|google_id|refresh_token/);
    expect(JSON.parse(body).messages[0].content[0].text).toBe(payload.text);
    const insert = trace.findIndex((sql) => sql.startsWith('INSERT INTO audit_log'));
    const commit = trace.indexOf('COMMITTED', insert);
    expect(insert).toBeGreaterThan(-1);
    expect(commit).toBeGreaterThan(insert);
    expect(trace.indexOf('FETCH')).toBeGreaterThan(commit);
    const audit = (await privacy.getAudit(owner)).entries[0]!;
    expect(audit).toMatchObject({ payloadSha256: createHash('sha256').update(payload.text).digest('hex'), payloadBytes: Buffer.byteLength(payload.text), provider: 'anthropic', status: 'succeeded' });
    expect(audit.sentAt).not.toBeNull();
    expect(JSON.stringify(audit)).not.toMatch(/Ramesh|LIC-123456789|\[\[CD_/);
    await expect(gateway.extract(context, payload)).rejects.toThrow('one-time');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects forged payloads before any network or audit operation', async () => {
    await optIn(); await approve();
    await expect(gateway.extract(context, { text: 'Name: Ramesh Kumar', redactionCount: 0 } as RedactedText)).rejects.toThrow('locally redacted');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await privacy.getAudit(owner)).entries).toHaveLength(0);
  });

  it('allows at most one consuming send across concurrent workers', async () => {
    await optIn(); await approve();
    const results = await Promise.allSettled([gateway.extract(context, payload), gateway.extract(context, payload)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((await privacy.getAudit(owner)).entries).toHaveLength(1);
  });

  it.each(['version', 'correction', 'scope'])('invalidates approval after a document %s change', async (kind) => {
    await optIn(); await approve();
    if (kind === 'version') await database.query("UPDATE items SET content_version='v2' WHERE id=$1", [context.itemId]);
    if (kind === 'correction') await database.query('UPDATE items SET correction_version=1 WHERE id=$1', [context.itemId]);
    if (kind === 'scope') await database.query('UPDATE items SET in_scope=false WHERE id=$1', [context.itemId]);
    await expect(gateway.extract(context, payload)).rejects.toThrow('changed');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects approvals for busy, stale and foreign documents', async () => {
    await optIn();
    await expect(privacy.createApproval(owner, { itemId: randomUUID(), purpose: 'extraction', contentVersion: 'v1', correctionVersion: 0 })).rejects.toThrow('not found');
    await expect(privacy.createApproval(owner, { itemId: context.itemId, purpose: 'extraction', contentVersion: 'stale', correctionVersion: 0 })).rejects.toThrow('changed');
    await database.query("UPDATE items SET status='processing' WHERE id=$1", [context.itemId]);
    await expect(approve()).rejects.toThrow('finish');
  });

  it('revokes previous approvals when reapproved and consumes no expired approvals', async () => {
    await optIn();
    const first = await approve(); const second = await approve();
    const status = await privacy.documentStatus(owner, context.itemId);
    expect(status.approvals.find((entry) => entry.id === first.id)?.revokedAt).not.toBeNull();
    await database.query("UPDATE external_ai_approvals SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE id=$1", [second.id]);
    await expect(gateway.extract(context, payload)).rejects.toThrow('one-time');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('honors the global kill switch after approval and even if personal switches remain enabled', async () => {
    await optIn(); await approve(); config.set('LOCAL_ONLY_MODE', true);
    await expect(gateway.extract(context, payload)).rejects.toThrow('local-only');
    expect((await privacy.getSettings(owner)).externalAiEffective).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks an approval reserved before an opt-out, even if the owner subsequently opts back in', async () => {
    await optIn(); await approve();
    const auditId = await privacy.reserveDispatch(context, metadata());
    await privacy.updateSettings(owner, { localOnly: true });
    await optIn();
    await expect(privacy.startDispatch(context, 'extraction', auditId, () => fetchSpy('https://api.anthropic.com/v1/messages'))).rejects.toThrow('revoked');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await privacy.getAudit(owner)).entries[0]).toMatchObject({ status: 'blocked', sentAt: null });
  });

  it('rechecks fresh consent between audit reservation and actual dispatch', async () => {
    await optIn(); await approve(); transactionCount = 0;
    beforeTransaction = async (count) => { if (count === 2) await database.query('UPDATE users SET allow_external_ai=false WHERE id=$1', [owner]); };
    await expect(gateway.extract(context, payload)).rejects.toMatchObject({ externalAttempted: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await privacy.getAudit(owner)).entries[0]).toMatchObject({ status: 'blocked', sentAt: null });
  });

  it('revokes an individual approval, excludes other users from history, and cascades data deletion', async () => {
    await optIn(); const approval = await approve();
    const stranger = randomUUID();
    await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1::uuid,$2,$1::text,$3)', [stranger, `${stranger}@example.test`, 'synthetic']);
    await expect(privacy.revokeApproval(stranger, approval.id)).rejects.toThrow('not found');
    await expect(privacy.documentStatus(stranger, context.itemId)).rejects.toThrow('not found');
    expect((await privacy.getAudit(stranger)).entries).toEqual([]);
    await privacy.revokeApproval(owner, approval.id);
    await expect(gateway.extract(context, payload)).rejects.toThrow('one-time');
    await approve(); await gateway.extract(context, payload);
    await database.query('DELETE FROM users WHERE id=$1', [owner]);
    expect((await database.query('SELECT id FROM external_ai_approvals')).rows).toEqual([]);
    expect((await database.query('SELECT id FROM audit_log')).rows).toEqual([]);
  });

  it('logs safe failed attempts without retrying or leaking echoed provider details', async () => {
    await optIn(); await approve();
    fetchSpy.mockRejectedValue(new Error('Secret echo: Ramesh LIC-123456789 synthetic-never-real'));
    const failure = await gateway.extract(context, payload).catch((error: unknown) => error);
    expect(failure).toMatchObject({ externalAttempted: true });
    expect(String(failure)).not.toMatch(/Ramesh|LIC-123456789|synthetic-never-real/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const audit = (await privacy.getAudit(owner)).entries[0]!;
    expect(audit.status).toBe('failed'); expect(audit.sentAt).not.toBeNull();
    await expect(gateway.extract(context, payload)).rejects.toThrow('one-time');
  });

  it('rejects malformed responses and mismatched placeholder namespaces without a second send', async () => {
    await optIn(); await approve();
    const other = redactor.redact('Name: Another Person');
    const token = other.text.match(/\[\[CD_[^\]]+\]\]/)![0];
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ person_name: token }) }] }), { status: 200 }));
    await expect(gateway.extract(context, payload)).rejects.toMatchObject({ externalAttempted: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((await privacy.getAudit(owner)).entries[0]?.status).toBe('failed');
  });

  it('uses separate draft-polish approval and rejects changes to protected slots', async () => {
    await optIn(); await approve('draft_polish');
    const draft = redactor.redact('Pay ₹18,420 by 14/12/2026.', { protectedValues: ['₹18,420', '14/12/2026'] });
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ text: 'Please pay later.' }) }] }), { status: 200 }));
    await expect(gateway.polish(context, draft, 'en')).rejects.toThrow();
    expect((await privacy.getAudit(owner)).entries[0]?.status).toBe('failed');
  });

  it('denies direct browser-role reads even after accidental grants', async () => {
    await optIn(); await approve(); await gateway.extract(context, payload);
    for (const role of ['anon', 'authenticated']) {
      await database.exec(`GRANT SELECT ON external_ai_approvals,audit_log TO ${role}; SET ROLE ${role}`);
      try {
        expect((await database.query('SELECT * FROM external_ai_approvals')).rows).toEqual([]);
        expect((await database.query('SELECT * FROM audit_log')).rows).toEqual([]);
      } finally { await database.exec(`RESET ROLE; REVOKE SELECT ON external_ai_approvals,audit_log FROM ${role}`); }
    }
  });
});
