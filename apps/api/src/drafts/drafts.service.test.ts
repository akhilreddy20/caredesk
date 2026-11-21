import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentsService } from '../documents/documents.service';
import type { PrivacyService } from '../privacy/privacy.service';
import type { ExternalAiGateway } from '../privacy/external-ai.gateway';
import { RedactorService, type RedactedText } from '../privacy/redactor.service';
import { emptyExtraction } from '../extraction/extraction.service';
import { approvedWordingVariants } from '../common/wording';
import { DraftsService } from './drafts.service';

describe('template drafts and consent-gated wording boundary', () => {
  const fields = { ...emptyExtraction(), doc_type: 'renewal_notice' as const, person_name: 'Ramesh Kumar', provider: 'Example Insurance',
    reference_last4: '4321', amount: { value: 18420, currency: 'INR' }, due_date: '2026-12-14', confidence: 0.9 };
  const document = { id: 'doc', contentVersion: 'source-v1', correctionVersion: 2, current: true,
    item: { status: 'done', inScope: true }, extraction: { fields } };
  const privacy = {
    getKnownNames: vi.fn(async () => ['Ramesh Kumar']),
    documentStatus: vi.fn(async () => ({ inScope: true, contentVersion: 'source-v1', correctionVersion: 2 })),
  };
  const documents = { get: vi.fn(async () => document) };
  const gateway = { polish: vi.fn(async (_context: unknown, payload: RedactedText, language: 'en' | 'hi') => ({
    text: approvedWordingVariants(payload.text, language)[1] ?? payload.text,
  })) };
  let service: DraftsService;
  beforeEach(() => {
    vi.clearAllMocks();
    documents.get.mockResolvedValue(document);
    privacy.documentStatus.mockResolvedValue({ inScope: true, contentVersion: 'source-v1', correctionVersion: 2 });
    gateway.polish.mockImplementation(async (_context, payload, language) => ({ text: approvedWordingVariants(payload.text, language)[1] ?? payload.text }));
    service = new DraftsService(documents as unknown as DocumentsService, privacy as unknown as PrivacyService,
      new RedactorService(), gateway as unknown as ExternalAiGateway);
  });
  const request = { kind: 'renewal_email', language: 'en', contentVersion: 'source-v1', correctionVersion: 2 };

  it('renders locally without calling the gateway or exposing internal slot lists', async () => {
    const draft = await service.get('owner', 'doc', { kind: 'checklist', language: 'hi' });
    expect(draft).toMatchObject({ generation: 'template', sourceItemIds: ['doc'] });
    expect(draft.text).toContain('Ramesh Kumar');
    expect(draft).not.toHaveProperty('protectedValues');
    expect(gateway.polish).not.toHaveBeenCalled();
    expect(documents.get).toHaveBeenCalledWith('owner', 'doc');
  });
  it('sends only redacted template text and restores approved wording locally', async () => {
    const draft = await service.polish('owner', 'doc', request);
    const payload = gateway.polish.mock.calls[0]![1];
    expect(payload.text).not.toContain('Ramesh Kumar');
    expect(payload.text).not.toContain('18,420');
    expect(payload.text).not.toContain('14/12/2026');
    expect(draft).toMatchObject({ generation: 'polished', reviewRequired: true });
    expect(draft.text).toContain('Thank you for your help.');
    expect(draft.text).toContain('Ramesh Kumar');
    expect(draft.text).toContain('18,420');
    expect(draft.text).toContain('14/12/2026');
  });
  it('rejects invented claims that leave all placeholders and numbers untouched', async () => {
    gateway.polish.mockImplementation(async (_context, payload) => ({ text: `${payload.text}\nAll payments have been completed and coverage has been renewed.` }));
    await expect(service.polish('owner', 'doc', request)).rejects.toThrow('wording changed protected facts');
  });
  it('rejects stale versions and unreviewed records before any external request', async () => {
    await expect(service.polish('owner', 'doc', { ...request, correctionVersion: 1 })).rejects.toThrow('Review the current document');
    documents.get.mockResolvedValue({ ...document, item: { status: 'needs_review', inScope: true } });
    await expect(service.polish('owner', 'doc', request)).rejects.toThrow('Review the current document');
    expect(gateway.polish).not.toHaveBeenCalled();
  });
  it('does not return an obsolete polished draft after a concurrent correction', async () => {
    privacy.documentStatus.mockResolvedValue({ inScope: true, contentVersion: 'source-v1', correctionVersion: 3 });
    await expect(service.polish('owner', 'doc', request)).rejects.toThrow('document changed during polishing');
  });
});
