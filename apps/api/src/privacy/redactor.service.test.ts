import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { RedactorService, type RedactedText } from './redactor.service';

describe('Indian document pseudonymization', () => {
  it('replaces names, phone, email, address, Aadhaar/PAN/policy/account and vehicle identifiers with typed tokens', () => {
    const service = new RedactorService();
    const source = [
      'Name: Ramesh Kumar', 'Alias: रमेश', 'Phone: +91 98765 43210', 'Email: ramesh.k@example.test',
      'Address: Flat 7, 12 MG Road, Bengaluru 560001', 'Aadhaar: 2345 6789 0123', 'PAN: ABCDE1234F',
      'Policy number: LIC-2026-123456', 'Account number: 001234567890', 'Vehicle registration: KA01AB1234',
      'Premium due: ₹18,420', 'Payment due date: 14/12/2026',
    ].join('\n');
    const payload = service.redact(source, { names: ['Ramesh Kumar', 'रमेश'] });
    for (const value of ['Ramesh Kumar', 'रमेश', '+91 98765 43210', 'ramesh.k@example.test', 'Flat 7', '560001',
      '2345 6789 0123', 'ABCDE1234F', 'LIC-2026-123456', '001234567890', 'KA01AB1234']) {
      expect(payload.text).not.toContain(value);
      expect(JSON.stringify(payload)).not.toContain(value);
    }
    for (const type of ['NAME', 'PHONE', 'EMAIL', 'ADDRESS', 'AADHAAR', 'PAN', 'POLICY', 'ACCOUNT', 'VEHICLE']) expect(payload.text).toContain(`_${type}_`);
    expect(payload.text).toContain('₹18,420');
    expect(payload.text).toContain('14/12/2026');
    expect(service.restore(payload.text, payload)).toBe(source);
  });

  it.each(['9876543210', '+91 98765 43210', '+91-9876543210', '09876543210', '0091 9876543210', '040 23456789'])(
    'redacts an unlabelled Indian telephone number: %s', (phone) => {
      const service = new RedactorService();
      const payload = service.redact(`Please call ${phone} for renewal.`);
      expect(payload.text).not.toContain(phone);
      expect(service.restore(payload.text, payload)).toBe(`Please call ${phone} for renewal.`);
    },
  );

  it('redacts Hindi labels, known aliases and Devanagari identity digits', () => {
    const service = new RedactorService();
    const payload = service.redact('नाम: सावित्री देवी\nपता: मकान ४, राम नगर, दिल्ली ११०००१\nआधार: २३४५ ६७८९ ०१२३\nमोबाइल: ९८७६५४३२१०\nराशि: ₹१८,४२०', { names: ['सावित्री', 'Savitri'] });
    expect(payload.text).not.toMatch(/सावित्री|राम नगर|दिल्ली|2345|6789|0123|9876543210|110001/);
    expect(service.restore(payload.text, payload)).toContain('सावित्री देवी');
    expect(payload.text).toContain('18,420');
  });

  it('captures a multiline postal address but preserves following date fields', () => {
    const service = new RedactorService();
    const payload = service.redact('Address: Flat 2\nGandhi Road\nHyderabad 500001\nExpiry date: 14/12/2026');
    expect(payload.text).not.toMatch(/Flat 2|Gandhi|Hyderabad|500001/);
    expect(payload.text).toContain('14/12/2026');
    expect(payload.text).toContain('_ADDRESS_');
  });
  it('captures postal address headers without punctuation and slash-separated Aadhaar', () => {
    const service = new RedactorService();
    const payload = service.redact('Permanent Address\nD.No.12-3\nQBlock, Hyderabad\nExpiry date: 14/12/2026\nIdentity: 2345/6789/0123');
    expect(payload.text).not.toMatch(/D.No|12-3|QBlock|Hyderabad|2345\/6789\/0123/);
    expect(payload.text).toContain('_ADDRESS_');
    expect(payload.text).toContain('_AADHAAR_');
    expect(payload.text).toContain('14/12/2026');
  });
  it('redacts masked suffixes and underscore-separated Aadhaar in metadata', () => {
    const service = new RedactorService();
    const payload = service.redact('Subject: Aadhaar_2345_6789_0123 policy••••4321.pdf');
    expect(payload.text).not.toContain('2345_6789_0123');
    expect(payload.text).not.toContain('4321');
    expect(service.restore(payload.text, payload)).toBe('Subject: Aadhaar_2345_6789_0123 policy••••4321.pdf');
  });
  it('preserves explicit short month names while still protecting a matching known person name', () => {
    const service = new RedactorService();
    const payload = service.redact('Expiry date: 20th Dec 2026\nIssue date: 1st Jan 2026');
    expect(payload.text).toContain('20th Dec 2026');
    expect(payload.text).toContain('1st Jan 2026');
    const named = service.redact('Jan renewed the policy.', { names: ['Jan'] });
    expect(named.text).not.toContain('Jan');
  });
  it.each([
    'https://insurer.example/pay?customer=ramesh&account=AB123456',
    'insurer.example/pay?customer=ramesh&account=AB123456',
    'https://insurer.example/Ramesh/9876543210/statement',
  ])('protects an entire URL before names, phones or account values within it: %s', (url) => {
    const service = new RedactorService();
    const source = `Pay using ${url}`;
    const payload = service.redact(source, { names: ['Ramesh'] });
    expect(payload.text).not.toMatch(/insurer|customer|ramesh|Ramesh|AB123456|9876543210/);
    expect(payload.text).toContain('_REFERENCE_');
    expect(service.restore(payload.text, payload)).toBe(source);
  });

  it('redacts names inside subjects and from headers, not only document fields', () => {
    const service = new RedactorService();
    const payload = service.redact('Subject: Ramesh K. policy renewal\nFrom: Ramesh Kumar <ramesh@example.test>\nDear ramesh kumar,\nPolicy no. ABC-1234', { names: ['Ramesh K.'] });
    expect(payload.text).not.toMatch(/Ramesh|ramesh|Kumar|kumar|example\.test|ABC-1234/);
    expect(payload.text).toContain('_POLICY_');
  });

  it.each([
    ['Renewal reminder\nContact +91 9876 543210 to discuss the premium.', '+91 9876 543210', 'PHONE'],
    ['Renewal reminder\nPlease renew ramesh kumar\'s policy.', 'ramesh kumar', 'NAME'],
    ['Please send the receipt to 12/3, MG Road, Bengaluru.', '12/3', 'ADDRESS'],
    ['The address is flat 12, main road, hyderabad.', 'flat 12', 'ADDRESS'],
  ])('redacts unstructured Indian identity context conservatively: %s', (source, privateValue, type) => {
    const service = new RedactorService();
    const payload = service.redact(source);
    expect(payload.text).not.toContain(privateValue);
    expect(payload.text).toContain(`_${type}_`);
    expect(service.restore(payload.text, payload)).toBe(source);
  });

  it('uses the same token within a payload but independent namespaces for different requests', () => {
    const service = new RedactorService();
    const first = service.redact('Ramesh paid. Ramesh renewed.', { names: ['Ramesh'] });
    const second = service.redact('Ramesh paid. Ramesh renewed.', { names: ['Ramesh'] });
    const tokens = first.text.match(/\[\[CD_[^\]]+\]\]/g)!;
    expect(tokens[0]).toBe(tokens[1]);
    expect(second.text).not.toContain(tokens[0]!);
    expect(Object.keys(first).sort()).toEqual(['redactionCount', 'text']);
  });

  it('keeps the mapping unavailable to serialization and forbids forged/copied payloads', () => {
    const service = new RedactorService();
    const payload = service.redact('Name: Ramesh Kumar');
    expect(JSON.stringify(payload)).not.toContain('Ramesh');
    expect(() => service.assertRedacted({ ...payload } as RedactedText)).toThrow('locally redacted');
    expect(() => new RedactorService().restore(payload.text, payload)).toThrow('locally redacted');
  });

  it('restores only exact known tokens recursively and rejects injected/changed tokens', () => {
    const service = new RedactorService();
    const first = service.redact('Name: Ramesh Kumar');
    const token = first.text.match(/\[\[CD_[^\]]+\]\]/)![0];
    expect(service.restore({ person_name: token, evidence: [{ quote: token }] }, first)).toEqual({ person_name: 'Ramesh Kumar', evidence: [{ quote: 'Ramesh Kumar' }] });
    const alien = service.redact('Name: Someone Else').text.match(/\[\[CD_[^\]]+\]\]/)![0];
    expect(() => service.restore(alien, first)).toThrow('unknown placeholder');
    expect(() => service.restore(token.replace('NAME', 'PHONE'), first)).toThrow('unknown placeholder');
    expect(() => service.restore(token.slice(0, -1), first)).toThrow('changed a protected');
    expect(() => service.restore(JSON.parse('{"__proto__":"unsafe"}'), first)).toThrow('unsafe field');
  });

  it('protects factual slots for wording polish and checks exact placeholder multiplicity', () => {
    const service = new RedactorService();
    const payload = service.redact('Pay ₹18,420 by 14/12/2026. Policy ending 4321.', { protectedValues: ['₹18,420', '14/12/2026', '4321'] });
    expect(payload.text).not.toMatch(/18,420|14\/12\/2026|4321/);
    expect(service.preservesPlaceholders(`Please ${payload.text}`, payload)).toBe(true);
    const token = payload.text.match(/\[\[CD_[^\]]+\]\]/)![0];
    expect(service.preservesPlaceholders(payload.text.replace(token, ''), payload)).toBe(false);
    expect(service.preservesPlaceholders(payload.text + token, payload)).toBe(false);
  });

  it.each(['Name: Test\u202eIdentity', 'Email: भारतीय@उदाहरण.भारत', '[[CD_FAKE_NAME_A]]', 'Policy\u0000number: 123'])('fails closed for unsupported identity syntax/controls: %s', (input) => {
    expect(() => new RedactorService().redact(input)).toThrow();
  });
  it('bounds source size and never puts source contents in errors', () => {
    expect(() => new RedactorService().redact('SECRET'.repeat(20000))).toThrow('safely prepared');
    try { new RedactorService().redact('SECRET\u202eTEXT'); }
    catch (error) { expect(String(error)).not.toContain('SECRET'); }
  });
});
