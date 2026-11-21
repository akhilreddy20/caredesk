import { describe, expect, it } from 'vitest';
import { extractionOutputSchema, type ExtractionOutput } from '@caredesk/shared';
import { fieldReviewReasons, mergeManualOverrides, splitChunks, structuredText } from './record-store.service';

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
