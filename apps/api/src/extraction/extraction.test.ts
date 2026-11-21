import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { extractionOutputSchema, findIndianDates, parseIndianAmount, parseIndianDate, type ExtractionOutput } from '@caredesk/shared';
import { ExtractionService, redactExtraction } from './extraction.service';
import type { JsonLlmRequest, JsonLlmService } from './json-llm.service';

const valid = (change: Partial<ExtractionOutput> = {}): ExtractionOutput => ({
  doc_type: 'health_insurance', person_name: 'Ramesh K.', provider: 'Star Health', reference_last4: '4321',
  amount: { value: 18420, currency: 'INR' }, issue_date: null, expiry_date: '2026-12-15', due_date: null,
  covered_persons: ['Ramesh K.'], vehicle_reg: null, summary: 'A health insurance policy for Ramesh.', confidence: 0.98,
  evidence: [{ field: 'expiry_date', quote: 'Valid until 15/12/2026' }], ...change,
});
const serviceFor = (data: ExtractionOutput, config: Record<string, unknown> = {}) => {
  const generate = vi.fn(async <T>(request: JsonLlmRequest<T>) => request.schema.parse(data));
  return { service: new ExtractionService({ generate } as unknown as JsonLlmService, new ConfigService(config)), generate };
};

describe('Indian explicit date parsing', () => {
  it.each([
    ['12/11/2026', '2026-11-12'], ['12th Dec 2026', '2026-12-12'], ['1st January, 2027', '2027-01-01'],
    ['29.02.2024', '2024-02-29'], ['20-11-2026', '2026-11-20'], ['2026-12-15', '2026-12-15'],
    ['२० नवंबर २०२६', '2026-11-20'], ['१५ दिसम्बर २०२६', '2026-12-15'],
  ])('parses %s as %s', (input, result) => expect(parseIndianDate(input)).toBe(result));
  it.each(['29/02/2025', '31/04/2026', '12/25/2026', '2026-02-30', 'Dec 2026', 'tomorrow', 'in one year', '12/11/26'])('does not guess %s', (input) => expect(parseIndianDate(input)).toBeNull());
  it('finds supported dates inside English/Hindi evidence', () => {
    expect(findIndianDates('रिपोर्ट: २० नवंबर २०२६; expiry 12th Dec 2026; no date next year.')).toEqual(['2026-11-20', '2026-12-12']);
  });
});

describe('Indian amount parsing', () => {
  it.each([
    ['₹18,420', 18420], ['Rs. 1,84,200.50', 184200.5], ['INR 5 lakh', 500000], ['₹1.25 crore', 12500000],
    ['Rs. 1 crore 25 lakh', 12500000], ['₹ १८,४२०', 18420], ['५ लाख रुपये', 500000], ['Rs 12500/-', 12500],
  ])('parses %s', (input, amount) => expect(parseIndianAmount(input)).toEqual({ value: amount, currency: 'INR' }));
  it('preserves explicit currencies', () => expect(parseIndianAmount('USD 42.50')).toEqual({ value: 42.5, currency: 'USD' }));
  it.each(['not stated', '-500', '₹200 due on 12/11/2026', '1.234', 'Infinity', '1 lakh something'])('rejects ambiguous amount %s', (input) => expect(parseIndianAmount(input)).toBeNull());
});

describe('strict extraction schema', () => {
  it('accepts all explicit fields and a supported date', () => expect(extractionOutputSchema.safeParse(valid()).success).toBe(true));
  it('rejects unexpected fields instead of persisting them', () => expect(extractionOutputSchema.safeParse({ ...valid(), full_policy_number: 'SH-123456789' }).success).toBe(false));
  it('rejects sensitive identifiers smuggled into evidence field names', () => expect(extractionOutputSchema.safeParse({ ...valid(), evidence: [{ field: 'PAN ABCDE1234F', quote: 'A person' }] }).success).toBe(false));
  it('rejects a full policy number in the suffix field', () => expect(extractionOutputSchema.safeParse(valid({ reference_last4: '12345678' })).success).toBe(false));
  it('rejects impossible calendar dates', () => expect(extractionOutputSchema.safeParse(valid({ expiry_date: '2026-02-30', evidence: [{ field: 'expiry_date', quote: '30/02/2026' }] })).success).toBe(false));
  it('requires evidence for every non-null date', () => expect(extractionOutputSchema.safeParse(valid({ evidence: [] })).success).toBe(false));
  it('requires the quote to support the same normalized date', () => expect(extractionOutputSchema.safeParse(valid({ evidence: [{ field: 'expiry_date', quote: 'Valid until 14/12/2026' }] })).success).toBe(false));
  it('rejects summaries longer than two sentences', () => expect(extractionOutputSchema.safeParse(valid({ summary: 'One sentence. Two sentences. Three sentences.' })).success).toBe(false));
  it('rejects confidence beyond one', () => expect(extractionOutputSchema.safeParse(valid({ confidence: 1.1 })).success).toBe(false));
  it('allows absent dates without inventing evidence', () => expect(extractionOutputSchema.safeParse(valid({ expiry_date: null, evidence: [] })).success).toBe(true));
});

describe('extraction review, source grounding, and privacy', () => {
  it('requires manual review for confidence below 0.7', async () => {
    const { service } = serviceFor(valid({ confidence: 0.69 }));
    expect((await service.extract({ kind: 'text', text: 'Valid until 15/12/2026', mimeType: 'text/plain', title: 'Policy', sourceType: 'drive' })).reviewReasons).toContain('low_confidence');
  });
  it('flags an expiring document without an expiry but not a lab report', async () => {
    const policy = serviceFor(valid({ expiry_date: null, evidence: [] })).service;
    const report = serviceFor(valid({ doc_type: 'lab_report', expiry_date: null, evidence: [] })).service;
    const input = { kind: 'text' as const, text: 'No dates given', mimeType: 'text/plain', title: 'Document', sourceType: 'drive' as const };
    expect((await policy.extract(input)).reviewReasons).toContain('missing_expiry_date');
    expect((await report.extract(input)).reviewReasons).not.toContain('missing_expiry_date');
  });
  it('does not accept an invented quote even when its date agrees with the output', async () => {
    const { service } = serviceFor(valid());
    await expect(service.extract({ kind: 'text', text: 'No expiry is present', mimeType: 'text/plain', title: 'Policy', sourceType: 'drive' })).rejects.toThrow();
  });
  it('normalizes scan whitespace when verifying literal text quotes', async () => {
    const { service } = serviceFor(valid());
    await expect(service.extract({ kind: 'text', text: 'Valid\n until  15/12/2026', mimeType: 'text/plain', title: 'Policy', sourceType: 'drive' })).resolves.toMatchObject({ reviewReasons: [] });
  });
  it('passes image/PDF bytes transiently to vision', async () => {
    for (const [kind, mimeType] of [['image', 'image/png'], ['pdf', 'application/pdf']] as const) {
      const { service, generate } = serviceFor(valid({ expiry_date: null, evidence: [] }));
      const bytes = Buffer.from('synthetic bytes');
      await service.extract({ kind, mimeType, data: bytes, title: 'Scan', sourceType: 'drive' });
      expect(generate.mock.calls[0]![0].media).toEqual({ mimeType, data: bytes });
    }
  });
  it('flags a truncated text input for review and reduces confidence', async () => {
    const { service } = serviceFor(valid({ expiry_date: null, evidence: [] }), { LLM_MAX_INPUT_CHARS: 10 });
    const result = await service.extract({ kind: 'text', text: 'A long document exceeding the input cap', mimeType: 'text/plain', title: 'Policy', sourceType: 'drive' });
    expect(result.reviewReasons).toContain('input_truncated');
    expect(result.data.confidence).toBeLessThan(0.7);
  });
  it('masks sensitive numbers before returning persistable output', () => {
    const result = redactExtraction(valid({
      summary: 'Policy number SH-999994321 belongs to PAN ABCDE1234F with Aadhaar 1234 5678 9012.',
      evidence: [{ field: 'reference_last4', quote: 'SH-999994321' }, { field: 'person_name', quote: 'PAN ABCDE1234F' }],
    }));
    const persisted = JSON.stringify(result);
    expect(persisted).not.toContain('SH-999994321');
    expect(persisted).not.toContain('ABCDE1234F');
    expect(persisted).not.toContain('1234 5678 9012');
    expect(persisted).toContain('4321');
  });
  it('rejects oversized or empty vision inputs before a provider call', async () => {
    const { service, generate } = serviceFor(valid(), { GOOGLE_DOWNLOAD_MAX_BYTES: 2 });
    await expect(service.extract({ kind: 'image', data: Buffer.from('123'), mimeType: 'image/png', title: 'Scan', sourceType: 'drive' })).rejects.toThrow('size limit');
    await expect(service.extract({ kind: 'pdf', data: Buffer.alloc(0), mimeType: 'application/pdf', title: 'Scan', sourceType: 'drive' })).rejects.toThrow('empty');
    expect(generate).not.toHaveBeenCalled();
  });
});
