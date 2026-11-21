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
    { confidence: 2 }, { amount: { value: -1, currency: 'INR' } }, { processing: { extractor: 'rules' } },
    { vehicle_reg: 'KA01AB1234', vehicle_match_key: 'a'.repeat(64) }, { vehicle_match_key: null },
  ])('rejects empty, unknown, sensitive, and malformed corrections: %j', (input) => {
    expect(documentFieldsPatchSchema.safeParse(input).success).toBe(false);
  });

  it('accepts explicit review as transport metadata without making it an extraction field', () => {
    expect(documentFieldsPatchSchema.parse({ reviewed: true })).toEqual({ reviewed: true });
    expect(documentFieldsPatchSchema.safeParse({ reviewed: 'true' }).success).toBe(false);
    expect(documentFieldsPatchSchema.safeParse({ reviewed: false }).success).toBe(false);
    expect(storedFieldsPatchSchema.safeParse({ reviewed: true }).success).toBe(false);
  });

  it('accepts a server-owned key only in persisted overrides, never a client patch', () => {
    const stored = { vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) };
    expect(storedFieldsPatchSchema.parse(stored)).toEqual(stored);
    expect(storedFieldsPatchSchema.safeParse({ ...stored, vehicle_match_key: 'not-a-fingerprint' }).success).toBe(false);
    expect(documentFieldsPatchSchema.safeParse(stored).success).toBe(false);
  });

  it('parses optional strong If-Match correction versions', () => {
    expect(correctionPrecondition(undefined)).toBeUndefined();
    expect(correctionPrecondition('"0"')).toBe(0);
    expect(correctionPrecondition('"12"')).toBe(12);
    for (const value of ['12', '"-1"', 'W/"1"', '*', '"9007199254740992"']) {
      expect(() => correctionPrecondition(value)).toThrow();
    }
  });

  it('accepts bounded learning metadata while keeping it outside persisted document fields', () => {
    const input = { expiry_date: '2029-12-14', learn: [{ field: 'expiry_date', label: 'Protection checkpoint', page: 2, line: 5 }] };
    expect(documentFieldsPatchSchema.safeParse(input).success).toBe(true);
    expect(storedFieldsPatchSchema.safeParse(input).success).toBe(false);
    for (const learn of [[], [{ field: 'summary', label: 'Description' }], [{ field: 'expiry_date', label: 'Date: 12/12/2026' }],
      [{ field: 'expiry_date', label: 'Protection checkpoint', regex: '.*' }]]) {
      expect(documentFieldsPatchSchema.safeParse({ expiry_date: '2029-12-14', learn }).success).toBe(false);
    }
  });
});
