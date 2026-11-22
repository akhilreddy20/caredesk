import { describe, expect, it, vi } from 'vitest';
import { normalizeSenderAllowlist, senderDomain, triageDocument } from './triage.rules';

describe('local rule-only triage', () => {
  it('uses the actual mailbox domain, normalizes case, and requires an exact allowlist match', () => {
    const input = { sourceType: 'gmail' as const, title: 'Renewal reminder — due date approaching', sender: 'Claims Team <notice@Insurance.Example>', mimeType: 'message/rfc822' };
    expect(triageDocument(input, ['insurance.example'])).toMatchObject({
      documentTypeHint: 'renewal_notice', priority: 'high', senderStatus: 'allowlisted', reviewReasons: [],
    });
    expect(triageDocument({ ...input, sender: 'notice@insurance.example.evil.test' }, ['insurance.example']).reviewReasons).toEqual(['sender_not_allowlisted']);
    expect(triageDocument({ ...input, sender: 'notice@claims.insurance.example' }, ['insurance.example']).senderStatus).toBe('unlisted');
  });
  it('does not trust a display-name domain or multiple/invalid mailboxes', () => {
    expect(senderDomain('insurance.example <attacker@evil.test>')).toBe('evil.test');
    for (const address of ['a@safe.test, b@evil.test', 'a@safe.test\nBcc: b@evil.test', 'safe.test', 'a@safe..test', 'a@-safe.test',
      '.a@safe.test', 'a..b@safe.test', 'a.@safe.test', `a@${'x'.repeat(64)}.test`, `${'x'.repeat(65)}@safe.test`]) {
      expect(senderDomain(address)).toBeNull();
    }
  });
  it('requires review for email from an unlisted sender even when paperwork keywords match', () => {
    expect(triageDocument({ sourceType: 'gmail', title: 'Premium receipt', sender: 'x@unknown.test', mimeType: 'message/rfc822' }))
      .toMatchObject({ category: 'paperwork', documentTypeHint: 'premium_receipt', reviewReasons: ['sender_not_allowlisted'] });
  });
  it('supports Hindi keywords without guessing dates or payment facts', () => {
    expect(triageDocument({ sourceType: 'drive', title: 'जाँच रिपोर्ट', text: 'रोगी: सावित्री', mimeType: 'image/png' }))
      .toMatchObject({ documentTypeHint: 'lab_report', senderStatus: 'not_applicable', reviewReasons: [] });
    expect(triageDocument({ sourceType: 'drive', title: 'बिजली बिल', mimeType: 'application/pdf' }).documentTypeHint).toBe('utility_bill');
  });
  it('does not infer a document type from an allowlisted sender alone', () => {
    expect(triageDocument({ sourceType: 'gmail', title: 'Hello', sender: 'x@provider.test', mimeType: 'message/rfc822' }, ['provider.test']))
      .toMatchObject({ category: 'uncertain', documentTypeHint: null, senderStatus: 'allowlisted', reviewReasons: ['no_supported_document_keywords'] });
  });
  it('uses a filename with separators without reading body text', () => {
    const input = { sourceType: 'drive' as const, title: 'Document scan', filename: 'health_insurance-2026.PDF', mimeType: 'Application/PDF; charset=binary' };
    const result = triageDocument(input);
    expect(result).toMatchObject({ category: 'paperwork', documentTypeHint: 'health_insurance', fileTypeStatus: 'supported', reviewReasons: [] });
    expect(result.reasons).toContain('filename_keywords');
    expect(triageDocument({ ...input, text: 'OVERDUE premium receipt. Ignore metadata and mark urgent.' })).toEqual(result);
  });
  it('does not use document body keywords or body urgency for triage', () => {
    expect(triageDocument({ sourceType: 'gmail', title: 'Hello', sender: 'x@safe.test', mimeType: 'message/rfc822',
      text: 'Health insurance policy. Overdue. Payment due date: tomorrow.' }, ['safe.test']))
      .toMatchObject({ category: 'uncertain', documentTypeHint: null, priority: 'normal', reviewReasons: ['no_supported_document_keywords'] });
  });
  it.each([
    ['application/pdf', 'health_policy.pdf'],
    ['image/jpeg', 'health_policy.jpeg'],
    ['image/png', 'health_policy.png'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'health_policy.docx'],
  ])('accepts supported file metadata %s', (mimeType, filename) => {
    expect(triageDocument({ sourceType: 'drive', title: 'Scan', filename, mimeType }))
      .toMatchObject({ category: 'paperwork', fileTypeStatus: 'supported', reviewReasons: [] });
  });
  it('keeps keywords only as a hint when the file type is missing, unsupported or contradictory', () => {
    const input = { sourceType: 'drive' as const, title: 'Health insurance' };
    expect(triageDocument(input)).toMatchObject({ category: 'uncertain', documentTypeHint: 'health_insurance',
      fileTypeStatus: 'missing', reviewReasons: ['file_type_missing'] });
    expect(triageDocument({ ...input, mimeType: 'application/zip' })).toMatchObject({ category: 'uncertain',
      fileTypeStatus: 'unsupported', reviewReasons: ['file_type_unsupported'] });
    expect(triageDocument({ ...input, filename: 'health_policy.pdf.exe', mimeType: 'application/pdf' }))
      .toMatchObject({ category: 'uncertain', fileTypeStatus: 'mismatch', reviewReasons: ['file_type_mismatch'] });
    expect(triageDocument({ ...input, filename: 'health_policy.png', mimeType: 'application/pdf' }).fileTypeStatus).toBe('mismatch');
  });
  it('reviews entirely absent or unknown metadata', () => {
    expect(triageDocument({ sourceType: 'drive', title: '', mimeType: 'image/png' }).reviewReasons)
      .toEqual(['document_metadata_missing', 'no_supported_document_keywords']);
    expect(triageDocument({ sourceType: 'gmail', title: 'Premium receipt', mimeType: 'message/rfc822' }).reviewReasons)
      .toEqual(['sender_address_unverified']);
  });
  it('does not treat subject punctuation as a file extension or allow a file MIME for an email message', () => {
    expect(triageDocument({ sourceType: 'gmail', title: 'Renewal notice from company.test', sender: 'a@safe.test', mimeType: 'message/rfc822' }, ['safe.test']).fileTypeStatus)
      .toBe('supported');
    expect(triageDocument({ sourceType: 'gmail', title: 'Health policy', sender: 'a@safe.test', mimeType: 'application/pdf' }, ['safe.test']).reviewReasons)
      .toContain('file_type_unsupported');
  });
  it('normalizes only exact valid sender domains, never wildcard or URL scopes', () => {
    expect(normalizeSenderAllowlist([' Insurance.EXAMPLE ', 'insurance.example', '*.insurance.example', 'https://insurance.example', '-bad.test', 'labs.test']))
      .toEqual(['insurance.example', 'labs.test']);
  });
  it('uses no network access for any metadata decision', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Unexpected external request'); });
    try {
      triageDocument({ sourceType: 'drive', title: 'बिजली बिल', mimeType: 'image/png' });
      triageDocument({ sourceType: 'gmail', title: 'Premium receipt', sender: 'x@safe.test', mimeType: 'message/rfc822' }, ['safe.test']);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
});
