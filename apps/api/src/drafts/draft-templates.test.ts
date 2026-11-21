import { describe, expect, it, vi } from 'vitest';
import { DRAFT_KINDS, DRAFT_WARNING_CODES, DOC_TYPES, type DraftContext, type DraftFacts } from '@caredesk/shared';
import { renderDraft, unchangedLiteralFacts } from './draft-templates';

function context(changes: Partial<DraftFacts> = {}): DraftContext {
  return { facts: { docType: 'health_insurance', holder: 'रमेश कुमार', provider: 'Example Insurance',
    providerContact: 'renewals@example.test', policyLast4: '4321', expiryDate: '2026-12-31', dueDate: '2026-12-14',
    lastPremium: { value: 18000, currency: 'INR' }, paymentAmount: { value: 18420, currency: 'INR' },
    vehicleLast4: null, ...changes }, sources: [], fieldSources: {}, warnings: [] };
}

describe('file-based local draft rendering', () => {
  for (const kind of DRAFT_KINDS) for (const language of ['en', 'hi']) {
    it(`renders ${kind} in ${language} from literal facts`, () => {
      const draft = renderDraft(context(), kind, language);
      expect(draft).toMatchObject({ kind, language, missingFields: [], languageReviewStatus: 'draft' });
      expect(draft.text).toContain('रमेश कुमार');
      expect(draft.subject === null).toBe(kind !== 'renewal_email');
      expect(draft.templateVersion).toMatch(/^[a-f0-9]{64}$/);
      expect(draft.text).not.toMatch(/undefined|null|NaN/);
    });
  }

  it('keeps last premium, renewal amount and independent deadlines distinct', () => {
    const renewal = renderDraft(context(), 'renewal_email', 'en');
    expect(renewal.subject).toBe('Renewal enquiry: health insurance / ••••4321');
    expect(renewal.recipient).toBe('renewals@example.test');
    expect(renewal.text).toContain('Provider contact: renewals@example.test');
    expect(renewal.text).toContain('Policy / reference ending: ••••4321');
    expect(renewal.text).toContain('Recorded expiry date: 31/12/2026');
    expect(renewal.text).toContain('Latest recorded premium: ₹18,000.00');
    expect(renewal.text).toContain('Recorded payment due date: 14/12/2026');
    expect(renewal.text).not.toContain('₹18,420.00');
    const payment = renderDraft(context(), 'payment_note', 'en');
    expect(payment.text).toContain('Amount stated in notice/bill: ₹18,420.00');
    expect(payment.text).toContain('Latest recorded premium: ₹18,000.00');
    expect(payment.text).toContain('whether any balance is still outstanding');
    expect(payment.text).toContain('does not confirm that a payment has been made');
    expect(payment.text).not.toContain('₹420.00');
    expect(payment.recipient).toBeNull();
  });

  it('uses unknown for required missing facts and hides the absent contact', () => {
    const draft = renderDraft(context({ holder: null, provider: null, providerContact: null, policyLast4: null,
      expiryDate: null, dueDate: null, lastPremium: null, paymentAmount: null }), 'renewal_email', 'en');
    expect(draft.missingFields).toEqual(['holder', 'provider', 'reference_last4', 'expiry_date', 'last_premium']);
    expect(draft.text).toContain('Holder: unknown');
    expect(draft.text).toContain('Recorded expiry date: unknown');
    expect(draft.text).toContain('Latest recorded premium: unknown');
    expect(draft.text).not.toContain('Provider contact:');
    expect(draft.recipient).toBeNull();
  });

  it('never infers a payment deadline or current amount from expiry or a receipt', () => {
    const draft = renderDraft(context({ dueDate: null, paymentAmount: null }), 'payment_note', 'en');
    expect(draft.text).toContain('Recorded payment due date: unknown');
    expect(draft.text).toContain('Amount stated in notice/bill: unknown');
    expect(draft.text).not.toContain('31/12/2026');
    expect(draft.missingFields).toEqual(['payment_amount', 'due_date']);
  });

  it('marks missing Hindi fields explicitly without filling them', () => {
    const draft = renderDraft(context({ holder: null, expiryDate: null, lastPremium: null }), 'renewal_email', 'hi');
    expect(draft.text).toContain('धारक का नाम: अज्ञात');
    expect(draft.text).toContain('दर्ज समाप्ति तारीख: अज्ञात');
    expect(draft.languageReviewStatus).toBe('draft');
  });

  it.each(['en', 'hi'])('keeps parent messages to one short warm paragraph in %s', (language) => {
    const draft = renderDraft(context(), 'parent_message', language);
    expect(draft.text).not.toContain('\n');
    expect(draft.text.length).toBeLessThan(900);
    expect(draft.text).toContain('31/12/2026');
    expect(draft.text).toContain('14/12/2026');
    expect(draft.text).not.toContain('•');
    const unknownParent = renderDraft(context({ holder: null, expiryDate: null, dueDate: null }), 'parent_message', language);
    expect(unknownParent.text).not.toMatch(/unknown|अज्ञात/);
    expect(unknownParent.missingFields).toEqual(['holder']);
  });

  for (const type of DOC_TYPES) {
    it(`provides document-specific preparation for ${type}`, () => {
      const en = renderDraft(context({ docType: type }), 'checklist', 'en');
      const hi = renderDraft(context({ docType: type }), 'checklist', 'hi');
      expect(en.text.match(/^• /gm)?.length).toBeGreaterThanOrEqual(2);
      expect(hi.text.match(/^• /gm)?.length).toBeGreaterThanOrEqual(2);
      expect(en.text).toContain('not confirmation that these documents exist');
      expect(hi.text).toContain('हर दस्तावेज़ ज़रूरी होने की पुष्टि नहीं होती');
    });
  }

  it('selects motor preparation without presenting health requirements as mandatory', () => {
    const motor = renderDraft(context({ docType: 'motor_insurance' }), 'checklist', 'en');
    const health = renderDraft(context({ docType: 'health_insurance' }), 'checklist', 'en');
    const lab = renderDraft(context({ docType: 'lab_report' }), 'checklist', 'en');
    expect(motor.text).toContain('vehicle registration certificate (RC)');
    expect(motor.text).toContain('PUC certificate');
    expect(motor.text).not.toContain('covered family members');
    expect(health.text).toContain('list of covered family members');
    expect(lab.text).toContain('does not interpret results');
  });

  it('renders stored text as data, never as recursive slot instructions', () => {
    const draft = renderDraft(context({ holder: '{{provider}}', provider: 'Actual provider' }), 'renewal_email', 'en');
    expect(draft.text).toContain('Holder: {{provider}}');
    expect(draft.text).toContain('Provider: Actual provider');
  });

  it('masks suffixes and removes header-control characters', () => {
    const draft = renderDraft(context({ holder: 'Ramesh\r\nBcc: hidden', policyLast4: 'SENSITIVE-POLICY-12344321',
      vehicleLast4: 'KA01AB1234', providerContact: 'renewals@example.test\r\nBcc:evil@example.test' }), 'checklist', 'en');
    expect(JSON.stringify(draft)).not.toContain('SENSITIVE-POLICY-12344321');
    expect(JSON.stringify(draft)).not.toContain('KA01AB1234');
    expect(draft.text).toContain('••••4321');
    expect(draft.text).toContain('••••1234');
    expect(draft.text).not.toContain('\r');
    expect(draft.protectedValues).not.toContain('renewals@example.test\r\nBcc:evil@example.test');
  });

  it('rejects invalid dates/amounts while preserving a real zero amount', () => {
    const invalid = renderDraft(context({ expiryDate: '2026-02-29', paymentAmount: { value: Number.NaN, currency: 'INR' },
      lastPremium: { value: -100, currency: 'INR' } }), 'renewal_email', 'en');
    expect(invalid.missingFields).toEqual(['expiry_date', 'last_premium']);
    const zero = renderDraft(context({ paymentAmount: { value: 0, currency: 'INR' } }), 'payment_note', 'en');
    expect(zero.text).toContain('Amount stated in notice/bill: ₹0.00');
    expect(zero.missingFields).not.toContain('payment_amount');
  });

  it.each(['a@example..test', '.a@example.test', 'a..b@example.test', 'a@example.test\r\nBcc:x@example.test'])
    ('hides an invalid provider email address: %s', (providerContact) => {
      const draft = renderDraft(context({ providerContact }), 'renewal_email', 'en');
      expect(draft.recipient).toBeNull();
      expect(draft.text).not.toContain('Provider contact:');
    });

  it('withholds conflicted fields even when a caller supplies a value', () => {
    const conflicting = { ...context(), warnings: ['conflicting_expiry_date', 'conflicting_contact'] as DraftContext['warnings'] };
    const draft = renderDraft(conflicting, 'renewal_email', 'en');
    expect(draft.text).toContain('Recorded expiry date: unknown');
    expect(draft.text).not.toContain('31/12/2026');
    expect(draft.recipient).toBeNull();
    expect(draft.warnings).toHaveLength(2);
  });

  it.each(['en', 'hi'])('has a readable translation for every warning in %s', (language) => {
    const draft = renderDraft({ ...context(), warnings: [...DRAFT_WARNING_CODES, 'source_needs_review'] }, 'renewal_email', language);
    expect(draft.warnings).toHaveLength(DRAFT_WARNING_CODES.length);
    for (const warning of draft.warnings) expect(warning.length).toBeGreaterThan(15);
  });

  it('does not convert non-INR amounts to rupees', () => {
    const draft = renderDraft(context({ lastPremium: { value: 1234.5, currency: 'USD' } }), 'renewal_email', 'en');
    expect(draft.text).toContain('1,234.50');
    expect(draft.text).not.toContain('₹1,234.50');
  });

  it('renders all variants with network access unavailable', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Unexpected network'); });
    try {
      for (const kind of DRAFT_KINDS) for (const language of ['en', 'hi']) {
        expect(renderDraft(context(), kind, language).text.length).toBeGreaterThan(30);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('retains the legacy literal comparison utility without a polish implementation', () => {
    expect(unchangedLiteralFacts('Pay 18000 by 14/12/2026.', 'By 14/12/2026, pay 18000.')).toBe(true);
    expect(unchangedLiteralFacts('Pay 18000.', 'Pay 18420.')).toBe(false);
  });
});
