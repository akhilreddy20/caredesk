import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentsService } from '../documents/documents.service';
import { emptyExtraction } from '../extraction/extraction.service';
import { DraftsService } from './drafts.service';

describe('local template drafts', () => {
  const fields = { ...emptyExtraction(), doc_type: 'renewal_notice' as const, person_name: 'Ramesh Kumar', provider: 'Example Insurance',
    reference_last4: '4321', amount: { value: 18420, currency: 'INR' }, due_date: '2026-12-14', confidence: 0.9 };
  const document = { id: 'doc', contentVersion: 'source-v1', correctionVersion: 2, current: true,
    item: { status: 'done', inScope: true }, extraction: { fields } };
  const documents = { get: vi.fn(async () => document) };
  let service: DraftsService;
  beforeEach(() => { vi.clearAllMocks(); documents.get.mockResolvedValue(document); service = new DraftsService(documents as unknown as DocumentsService); });
  it.each(['en', 'hi'])('renders a %s template without network or internal slot metadata', async (language) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    try {
      const draft = await service.get('owner', 'doc', { kind: 'checklist', language });
      expect(draft).toMatchObject({ generation: 'template', sourceItemIds: ['doc'] });
      expect(draft.text).toContain('Ramesh Kumar'); expect(draft).not.toHaveProperty('protectedValues');
      expect(fetchSpy).not.toHaveBeenCalled(); expect(documents.get).toHaveBeenCalledWith('owner', 'doc');
    } finally { fetchSpy.mockRestore(); }
  });
  it('marks uncertain records for human review', async () => {
    documents.get.mockResolvedValue({ ...document, item: { status: 'needs_review', inScope: true } });
    expect(await service.get('owner', 'doc', {})).toMatchObject({ reviewRequired: true });
  });
  it('rejects unsupported kinds and arbitrary request properties', async () => {
    await expect(service.get('owner', 'doc', { kind: 'custom', prompt: 'send it' })).rejects.toThrow('supported draft');
  });
  it('keeps the legacy polish endpoint permanently disabled regardless of revisions or old consent', async () => {
    await expect(service.polish('owner', 'doc', { kind: 'renewal_email', language: 'en', contentVersion: 'source-v1', correctionVersion: 2 })).rejects.toThrow('external AI are unavailable');
    expect(documents.get).not.toHaveBeenCalled();
  });
});
