import { describe, expect, it } from 'vitest';
import { senderDomain, triageDocument } from './triage.rules';

describe('local rule-only triage', () => {
  it('uses the actual mailbox domain, normalizes case, and requires an exact allowlist match', () => {
    const input = { sourceType: 'gmail' as const, title: 'Renewal reminder', sender: 'Claims Team <notice@Insurance.Example>', text: 'Payment due date: 14/12/2026' };
    expect(triageDocument(input, ['insurance.example'])).toMatchObject({
      documentTypeHint: 'renewal_notice', priority: 'high', senderStatus: 'allowlisted', reviewReasons: [],
    });
    expect(triageDocument({ ...input, sender: 'notice@insurance.example.evil.test' }, ['insurance.example']).reviewReasons).toEqual(['sender_not_allowlisted']);
    expect(triageDocument({ ...input, sender: 'notice@claims.insurance.example' }, ['insurance.example']).senderStatus).toBe('unlisted');
  });
  it('does not trust a display-name domain or multiple/invalid mailboxes', () => {
    expect(senderDomain('insurance.example <attacker@evil.test>')).toBe('evil.test');
    for (const address of ['a@safe.test, b@evil.test', 'a@safe.test\nBcc: b@evil.test', 'safe.test', 'a@safe..test', 'a@-safe.test']) {
      expect(senderDomain(address)).toBeNull();
    }
  });
  it('requires review for email from an unlisted sender even when paperwork keywords match', () => {
    expect(triageDocument({ sourceType: 'gmail', title: 'Premium receipt', sender: 'x@unknown.test' }))
      .toMatchObject({ category: 'paperwork', documentTypeHint: 'premium_receipt', reviewReasons: ['sender_not_allowlisted'] });
  });
  it('supports Hindi keywords without guessing dates or payment facts', () => {
    expect(triageDocument({ sourceType: 'drive', title: 'जाँच रिपोर्ट', text: 'रोगी: सावित्री' }))
      .toMatchObject({ documentTypeHint: 'lab_report', senderStatus: 'not_applicable', reviewReasons: [] });
    expect(triageDocument({ sourceType: 'drive', title: 'बिजली बिल' }).documentTypeHint).toBe('utility_bill');
  });
  it('does not infer a document type from an allowlisted sender alone', () => {
    expect(triageDocument({ sourceType: 'gmail', title: 'Hello', sender: 'x@provider.test' }, ['provider.test']))
      .toMatchObject({ category: 'uncertain', documentTypeHint: null, senderStatus: 'allowlisted' });
  });
});
