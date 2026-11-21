import { describe, expect, it } from 'vitest';
import type { ExtractionOutput, FamilyMember } from '@caredesk/shared';
import { buildLinks, sameRenewalCycle, type LinkDocument } from './linking.rules';

function doc(itemId: string, fields: Partial<ExtractionOutput> = {}, options: Partial<LinkDocument> = {}): LinkDocument {
  const value: ExtractionOutput = {
    doc_type: 'health_insurance', person_name: 'Ramesh Kumar', provider: 'Star Health Insurance Co Ltd',
    reference_last4: '1234', amount: { value: 18420, currency: 'INR' },
    issue_date: '2025-12-15', expiry_date: '2026-12-14', due_date: null,
    covered_persons: ['Ramesh Kumar'], vehicle_reg: null,
    summary: 'Family Health Optima policy covers Ramesh Kumar.', confidence: 0.98, evidence: [], ...fields,
  };
  return { itemId, userId: 'household', memberId: 'dad', sourceType: 'drive', fields: value, coveredMemberIds: ['dad'], status: 'done', ...options };
}
function notice(itemId = 'notice', fields: Partial<ExtractionOutput> = {}, options: Partial<LinkDocument> = {}): LinkDocument {
  return doc(itemId, {
    doc_type: 'renewal_notice', issue_date: '2026-11-20', due_date: '2026-12-14',
    summary: 'Renewal notice for Family Health Optima.', ...fields,
  }, { sourceType: 'gmail', ...options });
}
function receipt(itemId = 'receipt', fields: Partial<ExtractionOutput> = {}, options: Partial<LinkDocument> = {}): LinkDocument {
  return doc(itemId, {
    doc_type: 'premium_receipt', issue_date: '2026-12-10', expiry_date: null,
    summary: 'Premium receipt for Family Health Optima.', ...fields,
  }, { sourceType: 'gmail', ...options });
}

describe('cross-source policy linking', () => {
  it('links a Gmail notice and receipt to their Drive policy with matching provider and reference suffix', () => {
    const result = buildLinks([doc('policy'), notice(), receipt()]);
    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromItemId: 'notice', toItemId: 'policy', relation: 'renewal_notice_for', score: 0.99 }),
      expect.objectContaining({ fromItemId: 'receipt', toItemId: 'policy', relation: 'receipt_for', score: 0.99 }),
    ]));
    expect(result.every((link) => link.reason.length > 20)).toBe(true);
  });

  it('normalizes provider legal suffixes and camel-cased brands', () => {
    expect(buildLinks([doc('policy'), notice('notice', { provider: 'StarHealth Insurance' })])).toHaveLength(1);
    expect(buildLinks([doc('policy'), notice('notice', { provider: 'Star Health & Allied Insurance Company Limited' })])).toHaveLength(1);
  });

  it('uses distinctive product words with the same provider and assigned person when references are absent', () => {
    const result = buildLinks([doc('policy', { reference_last4: null }), notice('notice', { reference_last4: null })]);
    expect(result[0]).toMatchObject({ fromItemId: 'notice', toItemId: 'policy', relation: 'renewal_notice_for' });
    expect(result[0]?.reason).toContain('distinctive product words');
  });

  it('does not infer a product from generic insurance words or an unknown member', () => {
    expect(buildLinks([doc('policy', { reference_last4: null, summary: 'Health insurance policy.' }),
      notice('notice', { reference_last4: null, summary: 'Health insurance renewal notice.' })])).toEqual([]);
    expect(buildLinks([doc('policy', { reference_last4: null }),
      notice('notice', { reference_last4: null }, { memberId: null })])).toEqual([]);
  });

  it('does not match a generic provider name or a suffix without the provider', () => {
    expect(buildLinks([doc('policy', { provider: 'Health Insurance' }), notice('notice', { provider: 'Health Insurance' })])).toEqual([]);
    expect(buildLinks([doc('policy'), notice('notice', { provider: null })])).toEqual([]);
    expect(buildLinks([doc('policy'), notice('notice', { provider: 'Other Insurer' })])).toEqual([]);
    expect(buildLinks([doc('policy'), notice('notice', { provider: 'Star Health Care' })])).toEqual([]);
    expect(buildLinks([doc('policy', { reference_last4: '1', summary: 'Health insurance policy.' }),
      notice('notice', { reference_last4: '1', summary: 'Renewal notice.' })])).toEqual([]);
  });

  it('rejects explicit reference, person, and vehicle contradictions even when a fallback might match', () => {
    const policy = doc('policy');
    expect(buildLinks([policy, notice('notice', { reference_last4: '5678' })])).toEqual([]);
    expect(buildLinks([policy, notice('notice', {}, { memberId: 'mom' })])).toEqual([]);
    expect(buildLinks([doc('policy', { vehicle_reg: 'KA 01 AB 1234' }), notice('notice', { vehicle_reg: 'MH02CD5678' })])).toEqual([]);
  });

  it('uses private vehicle keys to distinguish identical visible registration suffixes', () => {
    const first = doc('policy-a', { doc_type: 'motor_insurance', vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) });
    const second = doc('policy-b', { doc_type: 'motor_insurance', vehicle_reg: '1234', vehicle_match_key: 'b'.repeat(64) });
    const renewal = notice('notice-b', { vehicle_reg: '1234', vehicle_match_key: 'b'.repeat(64) });
    expect(buildLinks([first, renewal])).toEqual([]);
    const links = buildLinks([first, second, renewal]);
    expect(links).toEqual([expect.objectContaining({ fromItemId: 'notice-b', toItemId: 'policy-b' })]);
    expect(JSON.stringify(links)).not.toContain('b'.repeat(64));
  });

  it('never treats registration suffixes alone as a vehicle match', () => {
    const policy = doc('policy', { doc_type: 'motor_insurance', vehicle_reg: '1234' });
    expect(buildLinks([policy, notice('notice', { vehicle_reg: '1234' })])).toEqual([]);
    expect(buildLinks([policy, notice('notice', { vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) })])).toEqual([]);
    expect(buildLinks([doc('policy', { vehicle_reg: 'KA01AB1234' }), notice('notice', { vehicle_reg: 'MH02CD1234' })])).toEqual([]);
  });

  it('allows a matched covered person on a family floater', () => {
    expect(buildLinks([doc('policy', {}, { coveredMemberIds: ['dad', 'mom'] }), notice('notice', {}, { memberId: 'mom' })])).toHaveLength(1);
  });

  it('leaves suffix collisions across two plausible policies unlinked', () => {
    expect(buildLinks([doc('policy-one'), doc('policy-two'), notice()])).toEqual([]);
  });

  it('never crosses household boundaries or links failed and low-confidence extractions', () => {
    expect(buildLinks([doc('policy'), notice('notice', {}, { userId: 'another-household' })])).toEqual([]);
    expect(buildLinks([doc('policy'), notice('notice', { confidence: 0.69 })])).toEqual([]);
    expect(buildLinks([doc('policy', {}, { status: 'failed' }), notice()])).toEqual([]);
    expect(buildLinks([doc('policy'), notice('notice', {}, { status: 'processing' })])).toEqual([]);
  });

  it('produces the same link order regardless of source ordering', () => {
    const docs = [doc('policy'), notice(), receipt()];
    expect(buildLinks(docs)).toEqual(buildLinks([...docs].reverse()));
  });
});

describe('linked document conflicts', () => {
  it('records a supported expiry disagreement with both source item IDs', () => {
    const result = buildLinks([doc('policy'), notice('notice', { expiry_date: '2026-12-15' })]);
    expect(result[0]?.conflicts).toEqual([expect.objectContaining({
      kind: 'expiry_date', itemIds: ['notice', 'policy'], left: '2026-12-15', right: '2026-12-14',
      detail: expect.stringContaining('15/12/2026'),
    })]);
  });

  it('records a same-cycle receipt amount disagreement once', () => {
    const result = buildLinks([doc('policy'), notice(), receipt('receipt', { amount: { value: 18000, currency: 'INR' } })]);
    const conflicts = result.flatMap((link) => link.conflicts);
    expect(conflicts).toEqual([expect.objectContaining({ kind: 'amount', itemIds: ['receipt', 'notice'], left: 18000, right: 18420 })]);
  });

  it('compares amounts using an explicit notice due date when the issue date is absent', () => {
    const renewal = notice('notice', { issue_date: null, due_date: '2026-12-10', expiry_date: '2026-12-20' });
    const paid = receipt('receipt', { issue_date: '2026-11-19', amount: { value: 18000, currency: 'INR' } });
    const conflicts = buildLinks([doc('policy'), renewal, paid]).flatMap((link) => link.conflicts);
    expect(conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'expiry_date', itemIds: ['notice', 'policy'] }),
      expect.objectContaining({ kind: 'amount', itemIds: ['receipt', 'notice'], left: 18000, right: 18420 }),
    ]));
    expect(conflicts).toHaveLength(2);
    expect(renewal.fields.issue_date).toBeNull();
  });

  it('does not compare currencies, missing amounts, or receipts from other years', () => {
    for (const paid of [
      receipt('receipt', { amount: { value: 200, currency: 'USD' } }),
      receipt('receipt', { amount: null }),
      receipt('receipt', { issue_date: '2025-12-10', amount: { value: 18000, currency: 'INR' } }),
      receipt('receipt', { issue_date: '2027-12-10', amount: { value: 18000, currency: 'INR' } }),
      receipt('receipt', { issue_date: null, amount: { value: 18000, currency: 'INR' } }),
    ]) expect(buildLinks([doc('policy'), notice(), paid]).flatMap((link) => link.conflicts)).toEqual([]);
  });

  it('does not compare amounts across different linked policies', () => {
    const result = buildLinks([
      doc('policy-one'), doc('policy-two', { reference_last4: '9876' }), notice(),
      receipt('receipt', { reference_last4: '9876', amount: { value: 18000, currency: 'INR' } }),
    ]);
    expect(result).toHaveLength(2);
    expect(result.flatMap((link) => link.conflicts)).toEqual([]);
  });

  it('defers links and conflicts until documents needing review are confirmed', () => {
    const result = buildLinks([doc('policy'), notice('notice', { expiry_date: '2026-12-15' }, { status: 'needs_review' })]);
    expect(result).toEqual([]);
  });

  it('uses a stated notice issue date as a lower bound and never invents missing receipt dates', () => {
    expect(sameRenewalCycle(receipt(), notice())).toBe(true);
    expect(sameRenewalCycle(receipt(), notice('notice', { issue_date: null }))).toBe(true);
    expect(sameRenewalCycle(receipt(), notice('notice', { issue_date: '2026-12-11' }))).toBe(false);
    expect(sameRenewalCycle(receipt('receipt', { issue_date: null }), notice())).toBe(false);
    expect(sameRenewalCycle(receipt(), notice('notice', { issue_date: null, due_date: null, expiry_date: null }))).toBe(false);
    expect(sameRenewalCycle(receipt(), notice('notice', {}, { userId: 'another-household' }))).toBe(false);
  });

  it.each([[-91, false], [-90, true], [-1, true], [0, true], [30, true], [31, false]] as const)(
    'bounds receipts %i days from the explicit due date when the notice issue date is unknown', (offset, matches) => {
      const date = new Date(Date.parse('2026-12-14T00:00:00Z') + offset * 86_400_000).toISOString().slice(0, 10);
      const renewal = notice('notice', { issue_date: null, due_date: '2026-12-14' });
      expect(sameRenewalCycle(receipt('receipt', { issue_date: date }), renewal)).toBe(matches);
    },
  );

  it('uses expiry only when due date is absent and keeps the explicit due date authoritative', () => {
    expect(sameRenewalCycle(receipt(), notice('notice', { issue_date: null, due_date: null, expiry_date: '2026-12-14' }))).toBe(true);
    expect(sameRenewalCycle(receipt(), notice('notice', { issue_date: null, due_date: '2027-12-14', expiry_date: '2026-12-14' }))).toBe(false);
    expect(sameRenewalCycle(receipt('receipt', { issue_date: '2025-12-10' }), notice('notice', { issue_date: null }))).toBe(false);
  });

  it('bounds undated-deadline notices to 90 days after their explicit issue date', () => {
    const renewal = notice('notice', { issue_date: '2026-11-01', due_date: null, expiry_date: null });
    expect(sameRenewalCycle(receipt('receipt', { issue_date: '2026-11-01' }), renewal)).toBe(true);
    expect(sameRenewalCycle(receipt('receipt', { issue_date: '2027-01-30' }), renewal)).toBe(true);
    expect(sameRenewalCycle(receipt('receipt', { issue_date: '2027-01-31' }), renewal)).toBe(false);
    expect(sameRenewalCycle(receipt('receipt', { issue_date: '2026-10-31' }), renewal)).toBe(false);
  });

  it('uses the explicit deadline window even when the notice was issued more than 90 days earlier', () => {
    const renewal = notice('notice', { issue_date: '2026-06-01', due_date: '2026-12-14' });
    expect(sameRenewalCycle(receipt('receipt', { issue_date: '2026-12-10' }), renewal)).toBe(true);
  });
});

describe('lab report ownership', () => {
  const dad: FamilyMember = { id: 'dad', userId: 'household', name: 'Ramesh Kumar', relation: 'father', dateOfBirth: null, aliases: [], createdAt: '' };

  it('links an assigned report directly to the correct household member', () => {
    const result = buildLinks([doc('lab', { doc_type: 'lab_report', provider: 'Lab', reference_last4: null })], [dad]);
    expect(result).toEqual([expect.objectContaining({ fromItemId: 'lab', toItemId: null, toMemberId: 'dad', relation: 'report_for' })]);
  });

  it('does not invent a person or accept a member belonging to another user', () => {
    expect(buildLinks([doc('lab', { doc_type: 'lab_report' }, { memberId: null })], [dad])).toEqual([]);
    expect(buildLinks([doc('lab', { doc_type: 'lab_report' })], [{ ...dad, userId: 'another-household' }])).toEqual([]);
  });
});
