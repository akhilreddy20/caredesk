import { describe, expect, it } from 'vitest';
import { correctionPrecondition, documentFieldsPatchSchema, storedFieldsPatchSchema } from './documents.dto';

describe('document correction validation', () => {
  it('accepts a partial field correction before its generated evidence is merged', () => {
    expect(documentFieldsPatchSchema.parse({ expiry_date: '2026-12-15' })).toEqual({ expiry_date: '2026-12-15' });
    expect(documentFieldsPatchSchema.parse({ coverage_start_date: '2027-01-01' })).toEqual({ coverage_start_date: '2027-01-01' });
  });

  it.each([
    {}, [], null, { member_id: 'someone' }, { full_policy_number: '123456789012' },
    { reference_last4: '1234567' }, { expiry_date: '31/02/2026' }, { expiry_date: '2026-02-31' }, { coverage_start_date: '2026-02-31' },
    { confidence: 2 }, { amount: { value: -1, currency: 'INR' } },
  ])('rejects empty, unknown, sensitive, and malformed corrections: %j', (input) => {
    expect(documentFieldsPatchSchema.safeParse(input).success).toBe(false);
  });

  it('accepts explicit review as transport metadata without making it an extraction field', () => {
    expect(documentFieldsPatchSchema.parse({ reviewed: true })).toEqual({ reviewed: true });
    expect(documentFieldsPatchSchema.safeParse({ reviewed: 'true' }).success).toBe(false);
    expect(documentFieldsPatchSchema.safeParse({ reviewed: false }).success).toBe(false);
    expect(storedFieldsPatchSchema.safeParse({ reviewed: true }).success).toBe(false);
  });

  it('parses optional strong If-Match correction versions', () => {
    expect(correctionPrecondition(undefined)).toBeUndefined();
    expect(correctionPrecondition('"0"')).toBe(0);
    expect(correctionPrecondition('"12"')).toBe(12);
    for (const value of ['12', '"-1"', 'W/"1"', '*', '"9007199254740992"']) {
      expect(() => correctionPrecondition(value)).toThrow();
    }
  });
});
