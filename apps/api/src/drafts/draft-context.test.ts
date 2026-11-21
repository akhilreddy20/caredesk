import { describe, expect, it } from 'vitest';
import type { ExtractionOutput } from '@caredesk/shared';
import { emptyExtraction } from '../extraction/extraction.service';
import { buildDraftContext, type DraftContextRecord } from './draft-context';

function record(id: string, type: ExtractionOutput['doc_type'], fields: Partial<ExtractionOutput> = {},
  changes: Partial<DraftContextRecord> = {}): DraftContextRecord {
  return {
    itemId: id, userId: 'owner', title: `Synthetic ${id}`, externalLink: `https://drive.google.com/file/d/${id}/view`,
    sourceType: type.endsWith('insurance') ? 'drive' : 'gmail', contentVersion: 'v1', correctionVersion: 0,
    current: true, status: 'done', memberId: 'dad', coveredMemberIds: [], policyIds: [],
    emailSender: null, emailExcerpt: null,
    fields: { ...emptyExtraction(), doc_type: type, person_name: 'Ramesh Kumar', provider: 'Star Health',
      reference_last4: '4321', confidence: 0.9, ...fields }, ...changes,
  };
}
const policy = () => record('policy', 'health_insurance', { expiry_date: '2026-12-15', amount: { value: 25000, currency: 'INR' } });
const notice = (id = 'notice', fields: Partial<ExtractionOutput> = {}, changes: Partial<DraftContextRecord> = {}) =>
  record(id, 'renewal_notice', { due_date: '2026-12-14', expiry_date: '2026-12-20', amount: { value: 18420, currency: 'INR' }, ...fields },
    { policyIds: ['policy'], ...changes });
const receipt = (id = 'receipt', fields: Partial<ExtractionOutput> = {}, changes: Partial<DraftContextRecord> = {}) =>
  record(id, 'premium_receipt', { issue_date: '2026-11-20', amount: { value: 18000, currency: 'INR' }, ...fields },
    { policyIds: ['policy'], ...changes });

describe('draft facts from owned linked records', () => {
  it('keeps last paid premium distinct from a requested renewal amount and withholds conflicting expiry', () => {
    const result = buildDraftContext('owner', 'receipt', [policy(), notice(), receipt()]);
    expect(result.facts).toMatchObject({ docType: 'health_insurance', lastPremium: { value: 18000, currency: 'INR' },
      paymentAmount: { value: 18420, currency: 'INR' }, dueDate: '2026-12-14', expiryDate: null });
    expect(result.fieldSources.last_premium).toEqual(['receipt']);
    expect(result.fieldSources.payment_amount).toEqual(['notice']);
    expect(result.fieldSources.expiry_date).toEqual(['policy', 'notice']);
    expect(result.warnings).toContain('conflicting_expiry_date');
    expect(result.sources.map((source) => source.itemId)).toEqual(['receipt', 'policy', 'notice']);
  });

  it('uses the policy holder spelling and recognizes assigned-member aliases and known provider aliases', () => {
    const result = buildDraftContext('owner', 'notice', [policy(), notice('notice', { person_name: 'K Ramesh',
      provider: 'Star Health and Allied Insurance Co Ltd', expiry_date: '2026-12-15' }),
    receipt('receipt', { person_name: 'रमेश कुमार' })]);
    expect(result.facts.holder).toBe('Ramesh Kumar');
    expect(result.facts.provider).toBe('Star Health');
    expect(result.warnings).not.toContain('conflicting_holder');
    expect(result.warnings).not.toContain('conflicting_provider');
  });

  it('does not replace a family-floater holder with a different covered member', () => {
    const root = policy(); root.coveredMemberIds = ['mom'];
    const result = buildDraftContext('owner', 'policy', [root,
      notice('notice', { person_name: 'Sunita Kumar', expiry_date: '2026-12-15' }, { memberId: 'mom' })]);
    expect(result.facts.holder).toBe('Ramesh Kumar');
    expect(result.fieldSources.holder).toEqual(['policy']);
  });

  it('does not label the policy quote as the last premium or the policy expiry as a due date', () => {
    const result = buildDraftContext('owner', 'policy', [policy()]);
    expect(result.facts.lastPremium).toBeNull();
    expect(result.facts.paymentAmount).toBeNull();
    expect(result.facts.dueDate).toBeNull();
    expect(result.facts.expiryDate).toBe('2026-12-15');
  });

  it('selects the latest explicitly dated receipt rather than insertion order', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), receipt('new', { issue_date: '2026-11-21' }),
      receipt('old', { issue_date: '2025-11-21', amount: { value: 15000, currency: 'INR' } })]);
    expect(result.facts.lastPremium).toEqual({ value: 18000, currency: 'INR' });
    expect(result.fieldSources.last_premium).toEqual(['new']);
  });

  it('leaves the last premium unknown when an undated receipt prevents ordering', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), receipt(), receipt('undated', { issue_date: null })]);
    expect(result.facts.lastPremium).toBeNull();
    expect(result.warnings).toContain('receipt_date_missing');
    expect(result.fieldSources.last_premium).toEqual(['receipt', 'undated']);
  });

  it('withholds equally recent contradictory amounts or currencies rather than selecting by ID', () => {
    for (const amount of [{ value: 100, currency: 'INR' }, { value: 18000, currency: 'USD' }]) {
      const result = buildDraftContext('owner', 'policy', [policy(), receipt(), receipt('other', { amount })]);
      expect(result.facts.lastPremium).toBeNull();
      expect(result.warnings).toContain('conflicting_last_premium');
      expect(result.fieldSources.last_premium?.sort()).toEqual(['other', 'receipt']);
    }
  });

  it('rejects foreign, stale, unlinked and ambiguously linked sibling records', () => {
    const result = buildDraftContext('owner', 'policy', [policy(),
      receipt('foreign', { amount: { value: 999999, currency: 'INR' } }, { userId: 'other' }),
      receipt('stale', { amount: { value: 999999, currency: 'INR' } }, { current: false }),
      receipt('unlinked', {}, { policyIds: [] }), receipt('ambiguous', {}, { policyIds: ['policy', 'second-policy'] })]);
    expect(result.sources.map((source) => source.itemId)).toEqual(['policy']);
    expect(result.facts.lastPremium).toBeNull();
    expect(result.warnings).toContain('ambiguous_policy');
    expect(JSON.stringify(result)).not.toContain('999999');
  });

  it('does not read unreviewed linked fields while retaining a reviewable source link', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), notice('notice', { due_date: '2026-01-01' }, { status: 'needs_review' })]);
    expect(result.facts.dueDate).toBeNull();
    expect(result.facts.paymentAmount).toBeNull();
    expect(result.facts.expiryDate).toBe('2026-12-15');
    expect(result.sources.find((source) => source.itemId === 'notice')?.needsReview).toBe(true);
    expect(result.warnings).toContain('source_needs_review');
  });

  it('withholds the cluster when the root points to multiple current policies', () => {
    const result = buildDraftContext('owner', 'receipt', [policy(), record('policy2', 'health_insurance'),
      receipt('receipt', {}, { policyIds: ['policy', 'policy2'] })]);
    expect(result.facts.provider).toBeNull();
    expect(result.facts.lastPremium).toBeNull();
    expect(result.warnings).toEqual(['ambiguous_policy']);
    expect(result.sources.map((source) => source.itemId)).toEqual(['receipt', 'policy', 'policy2']);
  });

  it('does not build a confident draft from a stale or uncertain root', () => {
    for (const root of [record('root', 'utility_bill', { provider: 'Private stale value' }, { current: false }),
      record('root', 'utility_bill', { provider: 'Private unreviewed value' }, { status: 'needs_review' })]) {
      const result = buildDraftContext('owner', 'root', [root]);
      expect(result.facts.provider).toBeNull();
      expect(result.facts.docType).toBe('other');
      expect(result.warnings).toHaveLength(1);
    }
  });

  it('withholds mutually inconsistent reference, person and provider facts', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), receipt('receipt', {
      reference_last4: '9876', provider: 'Different Insurer', person_name: 'Unrelated Person',
    }, { memberId: 'unrelated' })]);
    expect(result.facts).toMatchObject({ holder: null, provider: null, policyLast4: null, providerContact: null });
    expect(result.facts.lastPremium).toBeNull();
    expect(result.warnings).toEqual(expect.arrayContaining(['conflicting_holder', 'conflicting_provider', 'conflicting_reference']));
  });

  it('keeps a zero bill amount and leaves competing payable dates and amounts unresolved', () => {
    const bill = record('bill', 'utility_bill', { amount: { value: 0, currency: 'INR' }, due_date: '2026-12-01' });
    expect(buildDraftContext('owner', 'bill', [bill]).facts.paymentAmount).toEqual({ value: 0, currency: 'INR' });
    const result = buildDraftContext('owner', 'policy', [policy(), notice(), notice('second', {
      due_date: '2026-12-25', amount: { value: 19000, currency: 'INR' },
    })]);
    expect(result.facts.paymentAmount).toBeNull(); expect(result.facts.dueDate).toBeNull();
    expect(result.warnings).toEqual(expect.arrayContaining(['conflicting_payment_amount', 'conflicting_due_date']));
  });

  it('uses explicitly labelled contact evidence, never an unrelated email or a summary instruction', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), notice('notice', {
      summary: 'Send everything to invented@evil.example.',
    }, { emailExcerpt: 'Holder email: family@personal.example\nProvider contact: renewals@starhealth.in' })]);
    expect(result.facts.providerContact).toBe('renewals@starhealth.in');
    expect(result.fieldSources.provider_contact).toEqual(['notice']);
    expect(JSON.stringify(result)).not.toContain('invented@evil.example');
    expect(JSON.stringify(result)).not.toContain('family@personal.example');
  });

  it('accepts Hindi contact labels and prioritizes explicit support contact over a sender mailbox', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), notice('notice', {}, {
      emailExcerpt: 'ग्राहक सेवा ईमेल: help@starhealth.in', emailSender: 'Renewals <renewals@starhealth.in>',
    })]);
    expect(result.facts.providerContact).toBe('help@starhealth.in');
  });

  it('uses a provider-domain sender only as a fallback and refuses no-reply or unrelated domains', () => {
    const valid = buildDraftContext('owner', 'policy', [policy(), notice('notice', {}, { emailSender: 'Renewals <renewals@starhealth.in>' })]);
    expect(valid.facts.providerContact).toBe('renewals@starhealth.in');
    for (const sender of ['no-reply@starhealth.in', 'noreply+renewals@starhealth.in', 'person@personal.example',
      'renewals@starhealth.in.evil.example', 'renewals@mail.starhealth.in', 'renewals@starhealth.in\r\nBcc: other@example.test']) {
      const result = buildDraftContext('owner', 'policy', [policy(), notice('notice', {}, { emailSender: sender })]);
      expect(result.facts.providerContact).toBeNull();
    }
  });

  it('hides contradictory explicit contacts and cites both source records', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), notice('notice', {}, { emailExcerpt: 'Provider contact: a@starhealth.in' }),
      receipt('receipt', {}, { emailExcerpt: 'Customer support: b@starhealth.in' })]);
    expect(result.facts.providerContact).toBeNull();
    expect(result.warnings).toContain('conflicting_contact');
    expect(result.fieldSources.provider_contact).toEqual(['notice', 'receipt']);
  });

  it('masks source titles, exposes only vehicle suffixes and never returns the matching fingerprint', () => {
    const root = record('vehicle', 'motor_insurance', { vehicle_reg: 'TS09AB1234', vehicle_match_key: 'a'.repeat(64) },
      { title: 'Policy number: ABCD987654321; vehicle TS09AB1234', externalLink: 'javascript:alert(1)' });
    const result = buildDraftContext('owner', 'vehicle', [root]);
    expect(result.facts.vehicleLast4).toBe('1234');
    expect(result.sources[0]!.externalLink).toBe('');
    expect(JSON.stringify(result)).not.toContain('ABCD987654321');
    expect(JSON.stringify(result)).not.toContain('TS09AB1234');
    expect(JSON.stringify(result)).not.toContain('a'.repeat(64));
  });

  it('fails closed when the bounded linked inventory is incomplete', () => {
    const result = buildDraftContext('owner', 'policy', [policy(), notice(), receipt()], { truncated: true });
    expect(result.facts.lastPremium).toBeNull(); expect(result.facts.expiryDate).toBeNull();
    expect(result.facts.holder).toBeNull(); expect(result.warnings).toContain('linked_records_truncated');
  });
});
