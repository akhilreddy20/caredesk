import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { ExtractionOutput } from '@caredesk/shared';
import type { ActionsService } from '../actions/actions.service';
import type { DatabaseService } from '../common/database.service';
import type { RecordStoreService } from '../ingestion/record-store.service';
import type { LinkingService } from '../linking/linking.service';
import { DocumentsService } from './documents.service';

function setup(unprocessed = false) {
  const fields: ExtractionOutput = {
    doc_type: 'health_insurance', person_name: 'Ramesh Kumar', provider: 'Star Health', reference_last4: '1234',
    amount: { value: 18000, currency: 'INR' }, issue_date: '2025-12-15', expiry_date: '2026-12-14', due_date: null,
    covered_persons: ['Ramesh Kumar'], vehicle_reg: null, summary: 'Health insurance policy.', confidence: 0.98,
    evidence: [
      { field: 'issue_date', quote: 'Issue date: 15/12/2025' },
      { field: 'expiry_date', quote: 'Expires 14/12/2026' },
    ],
  };
  const record = {
    id: 'item', user_id: 'owner', title: 'Policy', mime_type: 'application/pdf', source_type: 'drive',
    external_link: 'https://drive.google.com/file/d/item/view', status: unprocessed ? 'failed' : 'done', modified_at: new Date('2026-11-20'),
    created_at: new Date('2026-11-20'), processed_at: new Date('2026-11-20'), content_version: 'version-one',
    processed_version: unprocessed ? null : 'version-one', correction_version: 3, in_scope: true, review_reasons: [] as string[], failure_reason: null,
    extraction_id: unprocessed ? null : 'extraction', member_id: 'dad', fields: unprocessed ? null : fields, covered_member_ids: ['dad'], assignment_score: '1',
    assignment_reason: 'Exact family alias match.', manual_overrides: {}, updated_at: new Date('2026-11-20'),
  };
  const query = vi.fn(async (sql: string, values: unknown[]) => {
    if (sql.includes('FROM links')) return { rows: [] };
    return { rows: values[0] === 'item' && values[1] === 'owner' ? [record] : [] };
  });
  const persist = vi.fn(async (input: { fields: ExtractionOutput; manualOverrides?: Partial<ExtractionOutput>; reviewReasons?: string[] }) => {
    record.fields = input.fields;
    record.extraction_id ??= 'manual-extraction';
    record.processed_version = record.content_version;
    record.review_reasons = input.reviewReasons ?? [];
    record.status = record.review_reasons.length ? 'needs_review' : 'done';
    record.manual_overrides = input.manualOverrides ?? {};
    record.correction_version += 1;
    return true;
  });
  const linking = { rebuild: vi.fn(async () => undefined) };
  const actions = { rebuild: vi.fn(async () => undefined) };
  const service = new DocumentsService(
    { query } as unknown as DatabaseService,
    { persist } as unknown as RecordStoreService,
    linking as unknown as LinkingService, actions as unknown as ActionsService,
  );
  return { service, record, persist, linking, actions, query };
}

describe('document ownership and correction consistency', () => {
  it('creates a manually confirmed record for an unreadable synced item without an extraction', async () => {
    const { service, persist, linking, actions } = setup(true);
    const result = await service.correct('owner', 'item', {
      doc_type: 'health_insurance', person_name: 'Ramesh Kumar', provider: 'Star Health',
      expiry_date: '2027-11-21', reference_last4: '1234', reviewed: true,
    }, 3);
    expect(result.extraction?.fields).toMatchObject({ doc_type: 'health_insurance', person_name: 'Ramesh Kumar', expiry_date: '2027-11-21', confidence: 1 });
    expect(result.extraction?.fields.evidence).toContainEqual({ field: 'expiry_date', quote: 'User correction: expiry_date=2027-11-21' });
    const saved = persist.mock.calls[0]?.[0];
    expect(saved?.manualOverrides).not.toHaveProperty('reviewed');
    expect(saved?.reviewReasons).toEqual([]);
    expect(linking.rebuild).toHaveBeenCalledWith('owner');
    expect(actions.rebuild).toHaveBeenCalledWith('owner');
  });

  it.each([{ doc_type: 'health_insurance' }, { reviewed: true }])('requires document type and explicit confirmation for an initial manual record', async (input) => {
    const { service, persist } = setup(true);
    await expect(service.correct('owner', 'item', input)).rejects.toMatchObject({ status: 400 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('keeps parser warnings until a person explicitly confirms review', async () => {
    const { service, record, persist } = setup();
    record.review_reasons = ['manual_entry_required', 'ambiguous_expiry_date', 'source_changed_after_manual_review', 'person_unmatched'];
    await service.correct('owner', 'item', { expiry_date: '2027-11-21' });
    expect(persist.mock.calls[0]?.[0].reviewReasons).toEqual(['manual_entry_required', 'ambiguous_expiry_date', 'source_changed_after_manual_review']);
    await service.correct('owner', 'item', { reviewed: true });
    expect(persist.mock.calls[1]?.[0].reviewReasons).toEqual([]);
    expect(persist.mock.calls[1]?.[0].fields.confidence).toBe(1);
  });

  it.each(['pending', 'processing'])('rejects manual initial entry while a %s source is unstable', async (status) => {
    const { service, record, persist } = setup(true);
    record.status = status;
    await expect(service.correct('owner', 'item', { doc_type: 'other', reviewed: true })).rejects.toMatchObject({ status: 409 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects manual initial entry for a source outside the selected scope', async () => {
    const { service, record, persist } = setup(true);
    record.in_scope = false;
    await expect(service.correct('owner', 'item', { doc_type: 'other', reviewed: true })).rejects.toMatchObject({ status: 409 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects invalid calendar dates even when review is confirmed', async () => {
    const { service, persist } = setup(true);
    await expect(service.correct('owner', 'item', { doc_type: 'health_insurance', expiry_date: '2026-02-31', reviewed: true })).rejects.toMatchObject({ status: 400 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('does not expose or modify documents owned by another account', async () => {
    const { service, persist } = setup();
    await expect(service.get('another-owner', 'item')).rejects.toMatchObject({ status: 404 });
    await expect(service.correct('another-owner', 'item', { summary: 'Changed summary.' })).rejects.toMatchObject({ status: 404 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('preserves existing overrides and replaces superseded date evidence with an explicit correction', async () => {
    const { service, record, persist, linking, actions } = setup();
    record.manual_overrides = { provider: 'Corrected Insurer' };
    const result = await service.correct('owner', 'item', { expiry_date: '2026-12-15' }, 3);
    expect(result.correctionVersion).toBe(4);
    expect(result.extraction?.fields).toMatchObject({ provider: 'Corrected Insurer', expiry_date: '2026-12-15' });
    expect(result.extraction?.fields.evidence).toContainEqual({ field: 'expiry_date', quote: 'User correction: expiry_date=2026-12-15' });
    expect(result.extraction?.fields.evidence).not.toContainEqual({ field: 'expiry_date', quote: 'Expires 14/12/2026' });
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({
      contentVersion: 'version-one', correctionVersion: 3, correction: true,
      manualOverrides: { provider: 'Corrected Insurer', expiry_date: '2026-12-15' },
    }));
    expect(linking.rebuild).toHaveBeenCalledWith('owner');
    expect(actions.rebuild).toHaveBeenCalledWith('owner');
  });

  it('supports a manually confirmed coverage start with explicit correction evidence', async () => {
    const { service, persist } = setup();
    const result = await service.correct('owner', 'item', { coverage_start_date: '2026-11-01', reviewed: true }, 3);
    expect(result.extraction?.fields.coverage_start_date).toBe('2026-11-01');
    expect(result.extraction?.fields.evidence).toContainEqual({
      field: 'coverage_start_date', quote: 'User correction: coverage_start_date=2026-11-01',
    });
    expect(persist.mock.calls[0]?.[0].manualOverrides).toMatchObject({ coverage_start_date: '2026-11-01', confidence: 1 });
  });

  it('redacts sensitive identifiers supplied through corrected prose before persistence', async () => {
    const { service, persist } = setup();
    await service.correct('owner', 'item', { summary: 'Policy number ABC123456789; PAN ABCDE1234F.' });
    const serialized = JSON.stringify(persist.mock.calls[0]?.[0]);
    expect(serialized).not.toContain('ABC123456789');
    expect(serialized).not.toContain('ABCDE1234F');
  });

  it('rejects a stale browser correction version before performing any write', async () => {
    const { service, persist } = setup();
    await expect(service.correct('owner', 'item', { summary: 'Updated summary.' }, 2)).rejects.toMatchObject({ status: 409 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects removal of date evidence as a validation error without writing', async () => {
    const { service, persist } = setup();
    await expect(service.correct('owner', 'item', { evidence: [] })).rejects.toMatchObject({ status: 400 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('reports a concurrent source change and does not rebuild actions for an unsaved correction', async () => {
    const { service, persist, actions, linking } = setup();
    persist.mockResolvedValueOnce(false);
    await expect(service.correct('owner', 'item', { summary: 'Updated summary.' })).rejects.toMatchObject({ status: 409 });
    expect(actions.rebuild).not.toHaveBeenCalled();
    expect(linking.rebuild).not.toHaveBeenCalled();
  });

  it('does not correct an extraction from an obsolete source revision', async () => {
    const { service, record, persist } = setup();
    record.content_version = 'version-two';
    await expect(service.correct('owner', 'item', { summary: 'Updated summary.' })).rejects.toMatchObject({ status: 409 });
    expect(persist).not.toHaveBeenCalled();
  });

  it('keeps vehicle matching metadata internal and preserves it on unrelated form saves', async () => {
    const { service, record, persist } = setup();
    const matchKey = 'a'.repeat(64);
    record.fields = { ...record.fields!, vehicle_reg: '1234', vehicle_match_key: matchKey };
    record.manual_overrides = { vehicle_reg: '1234', vehicle_match_key: matchKey, provider: 'Corrected insurer' };
    const before = await service.get('owner', 'item');
    expect(before.extraction?.fields).not.toHaveProperty('vehicle_match_key');
    expect(before.extraction?.manuallyCorrectedFields).not.toContain('vehicle_match_key');
    await service.correct('owner', 'item', { vehicle_reg: '1234', summary: 'A reviewed motor policy.' });
    expect(persist.mock.calls[0]?.[0].fields.vehicle_match_key).toBe(matchKey);
    expect(persist.mock.calls[0]?.[0].manualOverrides).toMatchObject({ vehicle_reg: '1234', vehicle_match_key: matchKey, provider: 'Corrected insurer' });
  });

  it('accepts a full changed registration for server hashing and never an arbitrary new suffix', async () => {
    const { service, record, persist } = setup();
    record.fields = { ...record.fields!, vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) };
    record.manual_overrides = { vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) };
    await expect(service.correct('owner', 'item', { vehicle_reg: '5678' })).rejects.toMatchObject({ status: 400 });
    expect(persist).not.toHaveBeenCalled();
    await service.correct('owner', 'item', { vehicle_reg: 'MH02CD5678' });
    expect(persist.mock.calls[0]?.[0].fields.vehicle_reg).toBe('MH02CD5678');
    expect(persist.mock.calls[0]?.[0].fields.vehicle_match_key).toBeUndefined();
    expect(persist.mock.calls[0]?.[0].manualOverrides).not.toHaveProperty('vehicle_match_key');
  });

  it('rejects a client-supplied vehicle fingerprint before loading or writing a document', async () => {
    const { service, persist, query } = setup();
    await expect(service.correct('owner', 'item', { vehicle_match_key: 'a'.repeat(64) })).rejects.toMatchObject({ status: 400 });
    expect(persist).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
});
