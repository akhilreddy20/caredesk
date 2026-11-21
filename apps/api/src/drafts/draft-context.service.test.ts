import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExtractionOutput } from '@caredesk/shared';
import type { DatabaseService } from '../common/database.service';
import type { DocumentsService } from '../documents/documents.service';
import { emptyExtraction } from '../extraction/extraction.service';
import { DraftContextService } from './draft-context.service';

let database: PGlite;
let service: DraftContextService;
type Document = Awaited<ReturnType<DocumentsService['get']>>;
function document(id: string, changes: Partial<Document> = {}): Document {
  return { id, contentVersion: 'v1', correctionVersion: 0, current: true,
    item: { status: 'done' }, ...changes } as Document;
}
async function insert(id: string, type: ExtractionOutput['doc_type'], overrides: Partial<ExtractionOutput> = {},
  owner = 'owner', metadata: { sender?: string; excerpt?: string; status?: string; inScope?: boolean; processedVersion?: string } = {}) {
  const fields: ExtractionOutput = { ...emptyExtraction(), doc_type: type, provider: 'Star Health', person_name: 'Ramesh Kumar',
    reference_last4: '4321', confidence: 0.9, ...overrides };
  for (const field of ['issue_date', 'expiry_date', 'due_date'] as const) {
    if (fields[field]) fields.evidence.push({ field, quote: `${field}: ${fields[field]}` });
  }
  await database.query(`INSERT INTO items(id,user_id,title,external_link,source_type,content_version,processed_version,
    correction_version,in_scope,status,email_sender,email_excerpt) VALUES($1,$2,$3,$4,$5,'v1',$6,0,$7,$8,$9,$10)`,
  [id, owner, `Synthetic ${id}`, `https://drive.google.com/file/d/${id}/view`, type.endsWith('insurance') ? 'drive' : 'gmail',
    metadata.processedVersion ?? 'v1', metadata.inScope ?? true, metadata.status ?? 'done', metadata.sender ?? null, metadata.excerpt ?? null]);
  await database.query('INSERT INTO extractions(item_id,user_id,fields,member_id,covered_member_ids) VALUES($1,$2,$3::jsonb,\'dad\',\'{}\')',
    [id, owner, JSON.stringify(fields)]);
}
async function link(from: string, to: string, relation: string, owner = 'owner', score = 0.99) {
  await database.query('INSERT INTO links(user_id,from_item_id,to_item_id,relation,score) VALUES($1,$2,$3,$4,$5)',
    [owner, from, to, relation, score]);
}

beforeAll(async () => {
  database = new PGlite();
  await database.exec(`
    CREATE TABLE items(id text PRIMARY KEY,user_id text,title text,external_link text,source_type text,
      content_version text,processed_version text,correction_version integer,in_scope boolean,status text,
      email_sender text,email_excerpt text);
    CREATE TABLE extractions(item_id text PRIMARY KEY,user_id text,fields jsonb,member_id text,covered_member_ids text[]);
    CREATE TABLE links(user_id text,from_item_id text,to_item_id text,relation text,score numeric);
  `);
  service = new DraftContextService({ query: (sql: string, values: unknown[]) => database.query(sql, values) } as unknown as DatabaseService);
});
beforeEach(async () => { await database.exec('TRUNCATE TABLE items,extractions,links;'); });
afterAll(async () => { await database?.close(); });

describe('draft context SQL snapshot', () => {
  it('reaches the policy and sibling notice from a receipt with real owner-scoped SQL', async () => {
    await insert('policy', 'health_insurance', { expiry_date: '2026-12-15' });
    await insert('receipt', 'premium_receipt', { issue_date: '2026-11-20', amount: { value: 18000, currency: 'INR' } });
    await insert('notice', 'renewal_notice', { expiry_date: '2026-12-20', due_date: '2026-12-14', amount: { value: 18420, currency: 'INR' } },
      'owner', { excerpt: 'Provider contact: renewals@starhealth.in' });
    await link('receipt', 'policy', 'receipt_for'); await link('notice', 'policy', 'renewal_notice_for');
    const result = await service.get('owner', 'receipt', document('receipt'));
    expect(result.sources.map((entry) => entry.itemId)).toEqual(['receipt', 'policy', 'notice']);
    expect(result.facts).toMatchObject({ docType: 'health_insurance', lastPremium: { value: 18000, currency: 'INR' },
      paymentAmount: { value: 18420, currency: 'INR' }, expiryDate: null, providerContact: 'renewals@starhealth.in' });
    expect(result.fieldSources.provider_contact).toEqual(['notice']);
  });

  it('excludes corrupt cross-account links, unrelated relations and low-score links', async () => {
    await insert('policy', 'health_insurance');
    await insert('foreign', 'renewal_notice', { amount: { value: 987654, currency: 'INR' } }, 'foreign-owner');
    await insert('wrong-link-owner', 'renewal_notice');
    await insert('duplicate', 'premium_receipt'); await insert('report', 'lab_report'); await insert('weak', 'renewal_notice');
    await link('foreign', 'policy', 'renewal_notice_for');
    await link('wrong-link-owner', 'policy', 'renewal_notice_for', 'foreign-owner');
    await link('duplicate', 'policy', 'duplicate_of'); await link('report', 'policy', 'report_for');
    await link('weak', 'policy', 'renewal_notice_for', 'owner', 0.2);
    const result = await service.get('owner', 'policy', document('policy'));
    expect(result.sources.map((entry) => entry.itemId)).toEqual(['policy']);
    expect(JSON.stringify(result)).not.toContain('987654');
    await expect(service.get('foreign-owner', 'policy', document('policy'))).rejects.toThrow('Document not found');
  });

  it('excludes stale, processing, withdrawn and invalid linked records from slots', async () => {
    await insert('policy', 'health_insurance');
    for (const [id, metadata] of [
      ['stale', { processedVersion: 'v0' }], ['processing', { status: 'processing' }], ['withdrawn', { inScope: false }],
    ] as const) {
      await insert(id, 'renewal_notice', { amount: { value: 999, currency: 'INR' } }, 'owner', metadata);
      await link(id, 'policy', 'renewal_notice_for');
    }
    await insert('invalid', 'renewal_notice'); await link('invalid', 'policy', 'renewal_notice_for');
    await database.query("UPDATE extractions SET fields=jsonb_set(fields,'{expiry_date}','\"2026-12-31\"') WHERE item_id='invalid'");
    const result = await service.get('owner', 'policy', document('policy'));
    expect(result.sources.map((entry) => entry.itemId)).toEqual(['policy']);
    expect(result.facts.paymentAmount).toBeNull();
  });

  it('refuses a root revision changed between authorization and the context snapshot', async () => {
    await insert('policy', 'health_insurance');
    await database.query("UPDATE items SET correction_version=1 WHERE id='policy'");
    await expect(service.get('owner', 'policy', document('policy'))).rejects.toThrow('document changed');
  });

  it('withholds stale root facts and ignores all of its old links', async () => {
    await insert('policy', 'health_insurance', { provider: 'Stale insurer', expiry_date: '2026-12-15' }, 'owner', { processedVersion: 'v0' });
    await insert('notice', 'renewal_notice'); await link('notice', 'policy', 'renewal_notice_for');
    const result = await service.get('owner', 'policy', document('policy', { current: false }));
    expect(result.sources.map((entry) => entry.itemId)).toEqual(['policy']);
    expect(result.facts.provider).toBeNull(); expect(result.facts.expiryDate).toBeNull();
    expect(result.warnings).toContain('source_outdated');
  });

  it('detects multiple owned policies without borrowing facts from either one', async () => {
    await insert('policy1', 'health_insurance'); await insert('policy2', 'health_insurance');
    await insert('receipt', 'premium_receipt', { issue_date: '2026-11-20', amount: { value: 123, currency: 'INR' } });
    await link('receipt', 'policy1', 'receipt_for'); await link('receipt', 'policy2', 'receipt_for');
    const result = await service.get('owner', 'receipt', document('receipt'));
    expect(result.warnings).toContain('ambiguous_policy'); expect(result.facts.lastPremium).toBeNull();
    expect(result.facts.holder).toBeNull();
  });

  it('requires the extraction itself to have the same owner', async () => {
    await insert('policy', 'health_insurance', { provider: 'Foreign extraction' });
    await database.query("UPDATE extractions SET user_id='foreign-owner' WHERE item_id='policy'");
    const result = await service.get('owner', 'policy', document('policy', { current: false }));
    expect(result.facts.provider).toBeNull(); expect(result.sources[0]?.docType).toBeNull();
    expect(JSON.stringify(result)).not.toContain('Foreign extraction');
  });

  it('limits the snapshot and never chooses a last receipt from an incomplete inventory', async () => {
    await insert('policy', 'health_insurance');
    for (let index = 0; index < 70; index++) {
      const id = `receipt-${index.toString().padStart(2, '0')}`;
      await insert(id, 'premium_receipt', { issue_date: '2026-11-20', amount: { value: 123, currency: 'INR' } });
      await link(id, 'policy', 'receipt_for');
    }
    const result = await service.get('owner', 'policy', document('policy'));
    expect(result.sources).toHaveLength(64); expect(result.warnings).toContain('linked_records_truncated');
    expect(result.facts.lastPremium).toBeNull(); expect(result.facts.provider).toBeNull();
  });
});
