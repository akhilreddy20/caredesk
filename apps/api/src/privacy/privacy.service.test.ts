import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ConfigService } from '@nestjs/config';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../common/database.service';
import { PrivacyService } from './privacy.service';

describe('permanent no-AI privacy contract', () => {
  let database: PGlite;
  let service: PrivacyService;
  let owner: string;
  let item: string;
  let config: ConfigService;
  beforeAll(async () => {
    database = new PGlite({ extensions: { vector } });
    await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
    for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql', '0004_local_first_privacy.sql']) {
      await database.exec(`BEGIN;\n${await readFile(new URL(`../../../../supabase/migrations/${file}`, import.meta.url), 'utf8')}\nCOMMIT;`);
    }
  });
  afterAll(async () => { await database?.close(); });
  beforeEach(async () => {
    await database.exec('DELETE FROM users;');
    owner = randomUUID(); item = randomUUID(); const source = randomUUID();
    await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1::uuid,$2,$1::text,$3)', [owner, `${owner}@example.test`, 'encrypted-synthetic']);
    await database.query("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive')", [source, owner]);
    await database.query(`INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,external_link,content_version,processed_version,status)
      VALUES($1,$2,$3,'synthetic','drive','Synthetic document','application/pdf','https://drive.google.com/file/d/synthetic/view','v1','v1','needs_review')`, [item, owner, source]);
    await database.query("INSERT INTO family_members(user_id,name,relation,aliases) VALUES($1,'Ramesh Kumar','father',ARRAY['रमेश','Ramesh K.'])", [owner]);
    config = new ConfigService({ DATABASE_URL: 'postgres://local:local@127.0.0.1:5432/caredesk', REDIS_URL: 'redis://127.0.0.1:6379', OCR_ENABLED: true });
    service = new PrivacyService({ async query(sql: string, values: unknown[] = []) {
      const result = await database.query(sql, values); return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    } } as unknown as DatabaseService, config);
  });
  it('exposes the existing response fields as permanently unavailable', async () => {
    expect(await service.getSettings(owner)).toMatchObject({ extractionMode: 'rules', localOnly: true,
      globalLocalOnly: true, allowExternalAi: false, externalAiEffective: false, externalConfigured: false,
      externalProvider: null, externalModel: null, localModelEndpoint: '', storageMode: 'local' });
  });
  it('discloses Supabase storage and private Docker Redis without enabling AI or exposing credentials', async () => {
    config.set('DATABASE_URL', 'postgresql://operator:synthetic-private-password@db.syntheticproject.supabase.co:5432/postgres');
    config.set('REDIS_URL', 'redis://redis:6379');
    const settings = await service.getSettings(owner);
    expect(settings).toMatchObject({ databaseLocation: 'remote', redisLocation: 'remote', storageMode: 'remote',
      extractionMode: 'rules', localOnly: true, globalLocalOnly: true, allowExternalAi: false,
      externalAiEffective: false, externalConfigured: false, externalProvider: null, externalModel: null });
    const outbound = settings.disclosures.outbound.join(' ');
    expect(outbound).toContain('verified TLS to the configured Supabase PostgreSQL database');
    expect(outbound).toContain('private Redis on this deployment’s Docker network');
    expect(outbound).toContain('run on the CareDesk app server');
    expect(outbound).toContain('Your browser receives');
    expect(outbound).not.toMatch(/refuses startup|storage stay|nothing leaves/);
    expect(JSON.stringify(settings)).not.toContain('synthetic-private-password');
    expect(JSON.stringify(settings)).not.toContain('syntheticproject');
  });
  it('identifies RDS storage accurately without exposing its endpoint or credentials', async () => {
    const endpoint = 'caredesk-demo.abcdefghijkl.us-west-2.rds.amazonaws.com';
    config.set('DATABASE_URL', `postgresql://operator:synthetic-rds-password@${endpoint}:5432/caredesk`);
    config.set('DATABASE_SSL_MODE', 'verify-full');
    const settings = await service.getSettings(owner);
    expect(settings).toMatchObject({ databaseLocation: 'remote', storageMode: 'remote',
      extractionMode: 'rules', localOnly: true, externalAiEffective: false });
    const outbound = settings.disclosures.outbound.join(' ');
    expect(outbound).toContain('verified TLS to the configured Amazon RDS PostgreSQL database');
    expect(outbound).not.toContain('Supabase');
    expect(JSON.stringify(settings)).not.toContain(endpoint);
    expect(JSON.stringify(settings)).not.toContain('synthetic-rds-password');
  });
  it('identifies encrypted Docker storage on the application host without calling it Supabase or exposing credentials', async () => {
    config.set('DATABASE_URL', 'postgresql://caredesk:synthetic-database-password@postgres:5432/caredesk');
    config.set('DATABASE_SSL_MODE', 'verify-full');
    config.set('REDIS_URL', 'rediss://:synthetic-queue-password@redis:6379');
    const settings = await service.getSettings(owner);
    expect(settings).toMatchObject({ databaseLocation: 'remote', redisLocation: 'remote', storageMode: 'local',
      extractionMode: 'rules', localOnly: true, externalAiEffective: false });
    const outbound = settings.disclosures.outbound.join(' ');
    expect(outbound).toContain('verified TLS to private PostgreSQL on the CareDesk app server’s Docker network');
    expect(outbound).toContain('verified TLS to private Redis');
    expect(outbound).toContain('This is server storage, not storage on your device');
    expect(outbound).not.toMatch(/Supabase|Amazon RDS|nothing leaves/);
    expect(JSON.stringify(settings)).not.toMatch(/synthetic-database-password|synthetic-queue-password|postgresql:\/\/|rediss:\/\//);
  });
  it('distinguishes server storage from the user device and private queue placement', async () => {
    config.set('REDIS_URL', 'redis://redis:6379');
    const settings = await service.getSettings(owner);
    expect(settings).toMatchObject({ databaseLocation: 'loopback', redisLocation: 'remote', storageMode: 'local' });
    expect(settings.disclosures.outbound.join(' ')).toContain('This is server storage, not storage on your device');
    expect(settings.disclosures.outbound.join(' ')).toContain('private Redis');
  });
  it('ignores historical account opt-ins and old server flags', async () => {
    await database.query('UPDATE users SET local_only=false,allow_external_ai=true WHERE id=$1', [owner]);
    config.set('LOCAL_ONLY_MODE', false); config.set('EXTRACTION_MODE', 'hybrid'); config.set('EXTERNAL_AI_API_KEY', 'synthetic-unused');
    expect(await service.getSettings(owner)).toMatchObject({ localOnly: true, allowExternalAi: false, extractionMode: 'rules', externalAiEffective: false });
    await expect(service.updateSettings(owner, { localOnly: false, allowExternalAi: true })).rejects.toThrow('external AI are unavailable');
    await expect(service.createApproval(owner, { itemId: item })).rejects.toThrow('external AI are unavailable');
  });
  it('permits safe sender changes and permanently normalizes stored preferences', async () => {
    await database.query('UPDATE users SET local_only=false,allow_external_ai=true WHERE id=$1', [owner]);
    expect(await service.updateSettings(owner, { senderAllowlist: ['EXAMPLE.TEST', 'example.test'] })).toMatchObject({ senderAllowlist: ['example.test'], localOnly: true, allowExternalAi: false });
    expect((await database.query('SELECT local_only,allow_external_ai FROM users WHERE id=$1', [owner])).rows[0]).toEqual({ local_only: true, allow_external_ai: false });
    expect(await service.getSenderAllowlist(owner)).toEqual(['example.test']);
    expect(await service.getKnownNames(owner)).toEqual(['Ramesh Kumar', 'रमेश', 'Ramesh K.']);
  });
  it('rejects malformed settings and unauthorized accounts', async () => {
    await expect(service.updateSettings(owner, { senderAllowlist: ['*.example.test'] })).rejects.toThrow('Invalid privacy');
    await expect(service.updateSettings(owner, { userId: randomUUID() })).rejects.toThrow('Invalid privacy');
    await expect(service.getSettings(randomUUID())).rejects.toThrow('session has ended');
    await expect(service.updateSettings(randomUUID(), { localOnly: true })).rejects.toThrow('session has ended');
  });
  it('never exposes usable historical approvals and keeps document ownership checks', async () => {
    await database.query("INSERT INTO external_ai_approvals(user_id,item_id,purpose,content_version,correction_version) VALUES($1,$2,'extraction','v1',0)", [owner, item]);
    expect(await service.documentStatus(owner, item)).toMatchObject({ itemId: item, contentVersion: 'v1', correctionVersion: 0, approvals: [] });
    await expect(service.documentStatus(randomUUID(), item)).rejects.toThrow('not found');
  });
  it('retains tenant-scoped historical audit and cascades it on account deletion', async () => {
    const approval = randomUUID();
    await database.query("INSERT INTO external_ai_approvals(id,user_id,item_id,purpose,content_version,correction_version) VALUES($1,$2,$3,'extraction','v1',0)", [approval, owner, item]);
    await database.query("INSERT INTO audit_log(user_id,item_id,approval_id,purpose,provider,model,redacted_text_sha256,redacted_text_bytes,status) VALUES($1,$2,$3,'extraction','anthropic','historical-synthetic',$4,20,'succeeded')", [owner, item, approval, '0'.repeat(64)]);
    expect((await service.getAudit(owner)).entries).toHaveLength(1);
    expect((await service.getAudit(randomUUID())).entries).toEqual([]);
    await expect(service.revokeApproval(randomUUID(), approval)).rejects.toThrow('not found');
    await service.revokeApproval(owner, approval);
    expect((await database.query('SELECT revoked_at FROM external_ai_approvals WHERE id=$1', [approval])).rows[0]).not.toEqual({ revoked_at: null });
    await database.query('DELETE FROM users WHERE id=$1', [owner]);
    expect((await database.query('SELECT id FROM external_ai_approvals')).rows).toEqual([]);
    expect((await database.query('SELECT id FROM audit_log')).rows).toEqual([]);
  });
  it('does not invoke fetch from any privacy setting or rejected approval', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    try {
      await service.getSettings(owner); await service.updateSettings(owner, { localOnly: true });
      await expect(service.createApproval(owner, {})).rejects.toThrow('external AI are unavailable');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });
});
