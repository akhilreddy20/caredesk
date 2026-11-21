import { describe, expect, it } from 'vitest';
import { extractionOutputSchema, type ExtractionOutput } from '@caredesk/shared';
import { fieldReviewReasons, mergeManualOverrides, protectVehicleForStorage, splitChunks, structuredText } from './record-store.service';

const record: ExtractionOutput = {
  doc_type: 'renewal_notice', person_name: 'Ramesh', provider: 'Star Health', reference_last4: '4321',
  amount: { value: 18420, currency: 'INR' }, issue_date: null, expiry_date: '2026-12-15', due_date: '2026-12-10',
  covered_persons: [], vehicle_reg: null, confidence: 0.96,
  summary: 'Star Health requests INR 18420 by 10/12/2026.',
  evidence: [{ field: 'expiry_date', quote: 'Policy expiry: 15/12/2026' },
    { field: 'due_date', quote: 'Pay INR 18420 by 10/12/2026' }, { field: 'amount.value', quote: 'Pay INR 18420' }],
};

describe('corrected records and short retrieval chunks', () => {
  it('replaces date evidence with explicitly marked user corrections', () => {
    const updated = mergeManualOverrides(record, { expiry_date: '2026-12-20' });
    expect(extractionOutputSchema.safeParse(updated).success).toBe(true);
    expect(updated.evidence.filter((entry) => entry.field === 'expiry_date')).toEqual([{ field: 'expiry_date', quote: 'User correction: expiry_date=2026-12-20' }]);
    expect(updated.summary).not.toContain('18420');
  });
  it('cannot retrieve an obsolete amount from old summaries or cross-field date quotes after correction', () => {
    const updated = mergeManualOverrides(record, { amount: { value: 18000, currency: 'INR' } });
    expect(updated.evidence.some((entry) => entry.field === 'amount.value')).toBe(false);
    expect(updated.evidence.find((entry) => entry.field === 'amount')?.quote).toContain('User correction:');
    const retrieval = structuredText(updated, true);
    expect(retrieval).toContain('Amount: INR 18000');
    expect(retrieval).not.toContain('18420');
    expect(retrieval).toContain('User-corrected record');
  });
  it('clears unsupported evidence for corrected null dates and retains review flags until facts are supplied', () => {
    const fields = mergeManualOverrides({ ...record, doc_type: 'health_insurance' }, { expiry_date: null });
    expect(fields.evidence.some((entry) => entry.field === 'expiry_date')).toBe(false);
    expect(fieldReviewReasons(fields)).toContain('missing_expiry_date');
    const corrected = mergeManualOverrides(fields, { expiry_date: '2027-01-01' });
    expect(fieldReviewReasons(corrected)).not.toContain('missing_expiry_date');
  });
  it('preserves an explicit user summary while excluding arbitrary prose from corrected retrieval', () => {
    const updated = mergeManualOverrides(record, { summary: 'The premium has been confirmed by the user.' });
    expect(updated.summary).toBe('The premium has been confirmed by the user.');
    expect(structuredText(updated, true)).not.toContain(updated.summary);
  });
  it('keeps structural omissions in review even after a human confirms the record', () => {
    const confirmed = { ...record, confidence: 1 };
    expect(fieldReviewReasons({ ...confirmed, due_date: null })).toContain('missing_due_date');
    expect(fieldReviewReasons({ ...confirmed, amount: null })).toContain('missing_amount');
    expect(fieldReviewReasons({ ...confirmed, doc_type: 'premium_receipt', issue_date: null })).toContain('missing_issue_date');
    expect(fieldReviewReasons({ ...confirmed, doc_type: 'rc', vehicle_reg: null })).toContain('missing_vehicle_reg');
    expect(fieldReviewReasons({ ...confirmed, coverage_start_date: '2027-01-01' })).toContain('date_order_conflict');
  });
  it('bounds and redacts chunks without accidentally truncating every chunk to metadata length', () => {
    const chunks = splitChunks('Policy number: 12/AB/004321\nAadhaar: 1234 5678 9012\n' + 'Readable content. '.repeat(500), 'source', 3);
    expect(chunks).toHaveLength(3);
    expect(chunks.every((chunk) => chunk.content.length > 500 && chunk.content.length <= 1200)).toBe(true);
    expect(JSON.stringify(chunks)).not.toContain('12/AB/004321');
    expect(JSON.stringify(chunks)).not.toContain('1234 5678 9012');
  });
});

describe('vehicle identity at the persistence boundary', () => {
  const key = Buffer.alloc(32, 17);
  const vehicle = (registration: string | null): ExtractionOutput => ({ ...record,
    doc_type: 'motor_insurance', vehicle_reg: registration,
    summary: registration ? `Motor policy for ${registration}.` : 'Motor policy.',
    evidence: [...record.evidence, ...(registration ? [{ field: 'vehicle_reg' as const, quote: `Registration: ${registration}` }] : [])],
  });
  const save = (userId: string, registration: string | null) => protectVehicleForStorage(userId, vehicle(registration), {}, key).fields;

  it('stores only the suffix and a stable, account-scoped fingerprint', () => {
    const first = save('owner', 'KA01AB1234');
    const formatted = save('owner', 'KA 01 AB 1234');
    const anotherOwner = save('another-owner', 'KA01AB1234');
    expect(first.vehicle_reg).toBe('1234');
    expect(first.vehicle_match_key).toMatch(/^[a-f0-9]{64}$/);
    expect(formatted.vehicle_match_key).toBe(first.vehicle_match_key);
    expect(anotherOwner.vehicle_match_key).not.toBe(first.vehicle_match_key);
    expect(JSON.stringify(first)).not.toContain('KA01AB1234');
  });

  it('never equates two vehicles that share the same displayed suffix', () => {
    const first = save('owner', 'KA01AB1234');
    const second = save('owner', 'MH02CD1234');
    expect(first.vehicle_reg).toBe(second.vehicle_reg);
    expect(first.vehicle_match_key).not.toBe(second.vehicle_match_key);
    expect(save('owner', '22BH1234AA').vehicle_reg).toBe('34AA');
  });

  it('masks manual values and evidence while retaining their server identity', () => {
    const corrected = mergeManualOverrides(vehicle(null), { vehicle_reg: 'KA01AB1234' });
    const result = protectVehicleForStorage('owner', corrected, { vehicle_reg: 'KA01AB1234' }, key);
    expect(result.manualOverrides).toEqual({ vehicle_reg: '1234', vehicle_match_key: result.fields.vehicle_match_key });
    expect(JSON.stringify(result)).not.toContain('KA01AB1234');
    expect(result.fields.evidence.some((entry) => entry.field === 'vehicle_reg')).toBe(true);
    expect(result.fields.evidence.some((entry) => entry.field === ('vehicle_match_key' as string))).toBe(false);
  });

  it('preserves a stored fingerprint across unrelated corrections and reprocessing', () => {
    const first = protectVehicleForStorage('owner', vehicle('KA01AB1234'), { vehicle_reg: 'KA01AB1234' }, key);
    const unrelated = mergeManualOverrides(first.fields, { ...first.manualOverrides, provider: 'Corrected insurer' });
    const saved = protectVehicleForStorage('owner', unrelated, { ...first.manualOverrides, provider: 'Corrected insurer' }, key);
    expect(saved.fields.vehicle_match_key).toBe(first.fields.vehicle_match_key);
    const reparsed = mergeManualOverrides(vehicle('MH02CD4567'), saved.manualOverrides);
    expect(protectVehicleForStorage('owner', reparsed, saved.manualOverrides, key).fields.vehicle_match_key).toBe(first.fields.vehicle_match_key);
    expect(fieldReviewReasons(saved.fields)).not.toContain('vehicle_identity_needs_review');
  });

  it('recomputes a changed full registration even when an older key is present', () => {
    const first = save('owner', 'KA01AB1234');
    const changed = mergeManualOverrides(first, { vehicle_reg: 'MH02CD1234', vehicle_match_key: first.vehicle_match_key });
    expect(changed.vehicle_match_key).toBeUndefined();
    const saved = protectVehicleForStorage('owner', changed, { vehicle_reg: 'MH02CD1234' }, key);
    expect(saved.fields.vehicle_match_key).not.toBe(first.vehicle_match_key);
    expect(saved.fields.vehicle_match_key).toBe(save('owner', 'MH02CD1234').vehicle_match_key);
  });

  it('does not assign an incoming vehicle identity to a suffix-only legacy override', () => {
    const fresh = save('owner', 'MH02CD1234');
    const merged = mergeManualOverrides(fresh, { vehicle_reg: '1234' });
    const saved = protectVehicleForStorage('owner', merged, { vehicle_reg: '1234' }, key);
    expect(saved.fields.vehicle_match_key).toBeNull();
    expect(saved.manualOverrides.vehicle_match_key).toBeNull();
    expect(fieldReviewReasons(saved.fields)).toContain('vehicle_identity_needs_review');
  });

  it('clears identity with the registration and excludes keys from retrieval prose', () => {
    const first = save('owner', 'KA01AB1234');
    const cleared = protectVehicleForStorage('owner', mergeManualOverrides(first, { vehicle_reg: null }), { vehicle_reg: null }, key);
    expect(cleared.fields.vehicle_reg).toBeNull();
    expect(cleared.fields.vehicle_match_key).toBeNull();
    expect(structuredText(first)).toContain('Vehicle registration ending: 1234');
    expect(structuredText(first)).not.toContain(first.vehicle_match_key!);
    expect(() => protectVehicleForStorage('owner', first, {}, Buffer.alloc(3))).toThrow('32 bytes');
  });
});
