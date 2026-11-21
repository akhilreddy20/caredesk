import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { ExtractionOutput } from '@caredesk/shared';
import type { ActionsService } from '../actions/actions.service';
import type { DatabaseService } from '../common/database.service';
import type { RecordStoreService } from '../ingestion/record-store.service';
import type { LinkingService } from '../linking/linking.service';
import { DocumentsService } from './documents.service';

function setup() {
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
    external_link: 'https://drive.google.com/file/d/item/view', status: 'done', modified_at: new Date('2026-11-20'),
    created_at: new Date('2026-11-20'), processed_at: new Date('2026-11-20'), content_version: 'version-one',
    processed_version: 'version-one', correction_version: 3, in_scope: true, review_reasons: [], failure_reason: null,
    extraction_id: 'extraction', member_id: 'dad', fields, covered_member_ids: ['dad'], assignment_score: '1',
    assignment_reason: 'Exact family alias match.', manual_overrides: {}, updated_at: new Date('2026-11-20'),
  };
  const query = vi.fn(async (sql: string, values: unknown[]) => {
    if (sql.includes('FROM links')) return { rows: [] };
    return { rows: values[0] === 'item' && values[1] === 'owner' ? [record] : [] };
  });
  const persist = vi.fn(async (input: { fields: ExtractionOutput; manualOverrides?: Partial<ExtractionOutput> }) => {
    record.fields = input.fields;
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
});
