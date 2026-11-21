import { describe, expect, it } from 'vitest';
import { emptyExtraction } from '../extraction/extraction.service';
import { DRAFT_KINDS, renderDraft, unchangedLiteralFacts } from './draft-templates';
import { approvedWordingVariants } from '../common/wording';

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
  it('allows wording changes but rejects added, removed, or altered numeric facts and destinations', () => {
    expect(unchangedLiteralFacts('Due 14/12/2026: ₹18,420', '₹18,420 is due 14/12/2026')).toBe(true);
    expect(unchangedLiteralFacts('Due 14/12/2026', 'Due 15/12/2026')).toBe(false);
    expect(unchangedLiteralFacts('Hello', 'Hello https://evil.example/pay')).toBe(false);
    expect(unchangedLiteralFacts('Hello', 'Please contact x@evil.test')).toBe(false);
  });
  it('rejects invented nonnumeric payment or coverage claims even when numeric facts are unchanged', () => {
    const before = renderDraft(fields, 'renewal_email', 'en').text;
    const invented = `${before}\nAll payments have been completed and coverage has been renewed.`;
    expect(unchangedLiteralFacts(before, invented)).toBe(true);
    expect(approvedWordingVariants(before, 'en')).not.toContain(invented);
    const formal = before.replace(/^Hello,/, 'Dear team,')
      .replace('Please confirm the renewal requirements for', 'Kindly confirm the renewal requirements for')
      .replace(/Thank you\.$/, 'Thank you for your help.');
    expect(approvedWordingVariants(before, 'en')).toContain(formal);
  });
});
