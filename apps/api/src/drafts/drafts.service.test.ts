import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import type { DraftContext } from '@caredesk/shared';
import type { DocumentsService } from '../documents/documents.service';
import type { DraftContextService } from './draft-context.service';
import { DraftsService } from './drafts.service';

describe('source-backed local template drafts', () => {
  const document = { id: 'doc', contentVersion: 'source-v1', correctionVersion: 2, current: true,
    item: { status: 'done', inScope: true } };
  const baseContext: DraftContext = {
    facts: { docType: 'health_insurance', holder: 'Ramesh Kumar', provider: 'Example Insurance',
      providerContact: 'renewals@example.test', policyLast4: '4321', expiryDate: '2026-12-31',
      dueDate: '2026-12-14', lastPremium: { value: 18000, currency: 'INR' },
      paymentAmount: { value: 18420, currency: 'INR' }, vehicleLast4: null },
    sources: [
      { itemId: 'doc', title: 'Masked policy', externalLink: 'https://drive.google.com/file/d/synthetic/view',
        sourceType: 'drive', docType: 'health_insurance', contentVersion: 'source-v1', correctionVersion: 2,
        current: true, needsReview: false },
      { itemId: 'receipt', title: 'Premium receipt', externalLink: 'https://mail.google.com/mail/u/0/#all/synthetic',
        sourceType: 'gmail', docType: 'premium_receipt', contentVersion: 'receipt-v1', correctionVersion: 0,
        current: true, needsReview: false },
    ],
    fieldSources: { holder: ['doc'], provider: ['doc'], reference_last4: ['doc'], expiry_date: ['doc'],
      provider_contact: ['receipt'], last_premium: ['receipt'] }, warnings: [],
  };
  const documents = { get: vi.fn(async () => document) };
  const contexts = { get: vi.fn(async (): Promise<DraftContext> => structuredClone(baseContext)) };
  let service: DraftsService;
  beforeEach(() => {
    vi.clearAllMocks();
    documents.get.mockResolvedValue(document);
    contexts.get.mockImplementation(async () => structuredClone(baseContext));
    service = new DraftsService(documents as unknown as DocumentsService, contexts as unknown as DraftContextService);
  });

  it.each(['en', 'hi'])('renders a %s template with source citations and no network', async (language) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    try {
      const draft = await service.get('owner', 'doc', { kind: 'renewal_email', language });
      expect(draft).toMatchObject({ generation: 'template', sourceItemIds: ['doc', 'receipt'],
        contentVersion: 'source-v1', correctionVersion: 2, recipient: 'renewals@example.test' });
      expect(draft.sources).toEqual(baseContext.sources);
      expect(draft.fieldSources.last_premium).toEqual(['receipt']);
      expect(draft.text).toContain('Ramesh Kumar');
      expect(draft.text).toContain('18,000');
      expect(draft).not.toHaveProperty('protectedValues');
      expect(draft.contextVersion).toMatch(/^[a-f0-9]{64}$/);
      expect(draft.templateVersion).toBeTruthy();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(documents.get).toHaveBeenCalledWith('owner', 'doc');
      expect(contexts.get).toHaveBeenCalledWith('owner', 'doc', document);
    } finally { fetchSpy.mockRestore(); }
  });

  it('changes the fingerprint for a linked correction without changing the root revision', async () => {
    const first = await service.get('owner', 'doc', { kind: 'payment_note' });
    const updated = structuredClone(baseContext);
    updated.sources[1]!.correctionVersion = 1;
    updated.facts.lastPremium = { value: 19000, currency: 'INR' };
    contexts.get.mockResolvedValue(updated);
    const second = await service.get('owner', 'doc', { kind: 'payment_note' });
    expect(second.contentVersion).toBe(first.contentVersion);
    expect(second.correctionVersion).toBe(first.correctionVersion);
    expect(second.contextVersion).not.toBe(first.contextVersion);
    expect((await service.get('owner', 'doc', { kind: 'payment_note' })).contextVersion).toBe(second.contextVersion);
  });

  it('checks primary ownership before requesting linked context', async () => {
    documents.get.mockRejectedValue(new NotFoundException('Document not found'));
    await expect(service.get('stranger', 'doc', {})).rejects.toThrow('Document not found');
    expect(contexts.get).not.toHaveBeenCalled();
  });

  it('keeps uncertain primary and conflicting linked records reviewable', async () => {
    documents.get.mockResolvedValue({ ...document, item: { status: 'needs_review', inScope: true } });
    expect(await service.get('owner', 'doc', {})).toMatchObject({ reviewRequired: true });
    documents.get.mockResolvedValue(document);
    const disputed = structuredClone(baseContext);
    disputed.facts.expiryDate = null;
    disputed.warnings = ['conflicting_expiry_date'];
    contexts.get.mockResolvedValue(disputed);
    const draft = await service.get('owner', 'doc', { kind: 'renewal_email' });
    expect(draft.reviewRequired).toBe(true);
    expect(draft.missingFields).toContain('expiry_date');
    expect(draft.warnings.length).toBeGreaterThan(0);
    expect(draft.text).not.toContain('31/12/2026');
  });

  it('lists file-backed languages and keeps Hindi native-speaker review pending', () => {
    const languages = service.languages().languages;
    expect(languages.map((language) => language.code)).toEqual(expect.arrayContaining(['en', 'hi']));
    expect(languages.find((language) => language.code === 'hi')?.reviewStatus).toBe('draft');
  });

  it.each([
    { kind: 'custom', prompt: 'send it' }, { language: '../../private' },
    { language: 'not-installed' }, { language: ['en', 'hi'] },
  ])('rejects unregistered languages and unsupported request properties: %j', async (query) => {
    await expect(service.get('owner', 'doc', query)).rejects.toThrow('supported draft');
    expect(documents.get).not.toHaveBeenCalled();
  });

  it('permanently disables the legacy polish endpoint regardless of old consent', async () => {
    await expect(service.polish('owner', 'doc', { kind: 'renewal_email', language: 'en', contentVersion: 'source-v1', correctionVersion: 2 }))
      .rejects.toThrow('external AI are unavailable');
    expect(documents.get).not.toHaveBeenCalled();
    expect(contexts.get).not.toHaveBeenCalled();
  });
});
