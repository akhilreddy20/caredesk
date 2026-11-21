import { describe, expect, it, vi } from 'vitest';
import { emptyExtraction } from '../extraction/extraction.service';
import { DRAFT_KINDS, renderDraft } from './draft-templates';

describe('local draft templates', () => {
  const fields = { ...emptyExtraction(), doc_type: 'renewal_notice' as const, person_name: 'रमेश कुमार', provider: 'Example Insurance',
    reference_last4: '4321', amount: { value: 18420, currency: 'INR' }, due_date: '2026-12-14', expiry_date: '2026-12-31', confidence: 0.9 };
  for (const kind of DRAFT_KINDS) for (const language of ['en', 'hi'] as const) {
    it(`fills ${kind} in ${language} without a model`, () => {
      const draft = renderDraft(fields, kind, language);
      expect(draft.text).toContain('रमेश कुमार');
      expect(draft.text).toContain('14/12/2026');
      expect(draft.text).toContain('18,420');
      expect(draft.text).toContain('••••4321');
      expect(draft.missingFields).toEqual([]);
      expect(draft.protectedValues).toContain('14/12/2026');
      expect(draft.subject === null).toBe(kind !== 'renewal_email');
    });
  }
  it('states missing facts instead of turning expiry into a payment deadline', () => {
    const draft = renderDraft({ ...fields, amount: null, due_date: null }, 'renewal_email', 'en');
    expect(draft.text).toContain('Payment due date: not recorded');
    expect(draft.text).toContain('Expiry date: 31/12/2026');
    expect(draft.missingFields).toEqual(['amount', 'due_date']);
    expect(draft.text).not.toContain('Pay ₹');
  });
  it('does not turn unstructured summary claims into renewal or payment assertions', () => {
    const untrusted = { ...fields, summary: 'All payments have been completed and coverage has been renewed.' };
    for (const kind of DRAFT_KINDS) for (const language of ['en', 'hi'] as const) {
      const original = renderDraft(fields, kind, language);
      const draft = renderDraft(untrusted, kind, language);
      expect(draft).toEqual(original);
      expect(draft.text).not.toContain(untrusted.summary);
    }
  });
  it('renders all template variants with the network unavailable', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Unexpected network call'); });
    try {
      for (const kind of DRAFT_KINDS) for (const language of ['en', 'hi'] as const) {
        const draft = renderDraft(fields, kind, language);
        expect(draft.text).toContain('14/12/2026');
        expect(draft.text).toContain('18,420');
        expect(draft.kind).toBe(kind);
        expect(draft.language).toBe(language);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });
});
