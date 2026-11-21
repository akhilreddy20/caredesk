import { describe, expect, it } from 'vitest';
import type { ExtractionOutput, FamilyMember } from '@caredesk/shared';
import { buildLinks, type LinkDocument, type ProposedLink } from '../linking/linking.rules';
import { ageOn, currentCoverage, generateActions, indianToday } from './action-rules';

const USER = '00000000-0000-4000-8000-000000000001';
const TODAY = '2026-11-21';
const father: FamilyMember = { id: 'father', userId: USER, name: 'Ramesh', relation: 'father', dateOfBirth: '1967-03-04', aliases: ['रमेश'], createdAt: '2026-01-01T00:00:00Z' };
const mother: FamilyMember = { ...father, id: 'mother', name: 'Sita', relation: 'mother', dateOfBirth: '1971-03-04' };
function doc(id: string, fields: Partial<ExtractionOutput> = {}, overrides: Partial<LinkDocument> = {}): LinkDocument {
  const base: ExtractionOutput = {
    doc_type: 'health_insurance', person_name: 'Ramesh', provider: 'Suraksha', reference_last4: '4321',
    amount: { value: 18420, currency: 'INR' }, issue_date: '2026-01-01', expiry_date: '2026-12-12', due_date: null,
    covered_persons: [], vehicle_reg: null, summary: 'Suraksha HealthPlus policy.', confidence: 0.95, evidence: [],
  };
  return { itemId: id, userId: USER, memberId: father.id, sourceType: 'drive', fields: { ...base, ...fields }, coveredMemberIds: [], status: 'done', ...overrides };
}
function actions(documents: LinkDocument[], options: { members?: FamilyMember[]; today?: string; links?: ProposedLink[]; deferGaps?: boolean } = {}) {
  return generateActions({ userId: USER, documents, members: options.members ?? [], today: options.today ?? TODAY, links: options.links ?? buildLinks(documents), deferGaps: options.deferGaps });
}
const expiry = (days: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

describe('expiry and overdue action rules', () => {
  it.each([[46, null], [45, 'warn'], [8, 'warn'], [7, 'critical'], [0, 'critical']] as const)('handles the %i-day boundary without guessing dates', (days, severity) => {
    const result = actions([doc('policy', { expiry_date: expiry(days) })]);
    expect(result.filter((action) => action.kind === 'expiring').map((action) => action.severity)).toEqual(severity ? [severity] : []);
    expect(result.some((action) => action.kind === 'overdue')).toBe(false);
  });

  it('reuses the same key while a warning becomes critical', () => {
    const policy = doc('policy', { expiry_date: '2026-12-12' });
    const warn = actions([policy], { today: '2026-11-01' })[0]!;
    const critical = actions([policy], { today: '2026-12-05' })[0]!;
    expect([warn.severity, critical.severity]).toEqual(['warn', 'critical']);
    expect(warn.dedupeKey).toBe(critical.dedupeKey);
    expect(warn.detail).toContain('12/12/2026');
  });

  it('treats yesterday as overdue and an old receipt does not hide it', () => {
    const policy = doc('policy', { expiry_date: '2026-11-20' });
    const receipt = doc('receipt', { doc_type: 'premium_receipt', issue_date: '2026-01-02', expiry_date: null }, { sourceType: 'gmail' });
    expect(actions([policy, receipt]).filter((action) => action.kind === 'overdue')).toHaveLength(1);
  });

  it('accepts a later dated linked receipt but does not invent renewed coverage', () => {
    const policy = doc('policy', { expiry_date: '2026-11-20' });
    const receipt = doc('receipt', { doc_type: 'premium_receipt', issue_date: '2026-11-20', expiry_date: null }, { sourceType: 'gmail' });
    const result = actions([policy, receipt], { members: [father] });
    expect(result.some((action) => action.kind === 'overdue')).toBe(false);
    expect(result.filter((action) => action.kind === 'missing')).toHaveLength(1);
    expect(currentCoverage(receipt, TODAY)).toBe(false);
  });

  it('does not accept future or uncertain receipts as proof of renewal', () => {
    const policy = doc('policy', { expiry_date: '2026-11-20' });
    for (const receipt of [
      doc('future', { doc_type: 'premium_receipt', issue_date: '2026-11-22', expiry_date: null }, { sourceType: 'gmail' }),
      doc('uncertain', { doc_type: 'premium_receipt', issue_date: '2026-11-21', expiry_date: null, confidence: 0.5 }, { sourceType: 'gmail' }),
      doc('review', { doc_type: 'premium_receipt', issue_date: '2026-11-21', expiry_date: null }, { sourceType: 'gmail', status: 'needs_review' }),
    ]) expect(actions([policy, receipt]).some((action) => action.kind === 'overdue')).toBe(true);
  });

  it('supersedes an old policy only with an explicitly newer current policy for the same person', () => {
    const old = doc('old', { issue_date: '2025-01-01', expiry_date: '2026-01-01' });
    const renewed = doc('new', { issue_date: '2026-01-01', expiry_date: '2027-01-01' });
    expect(actions([old, renewed]).some((action) => action.kind === 'overdue')).toBe(false);
    expect(actions([old, { ...renewed, memberId: mother.id }]).some((action) => action.kind === 'overdue')).toBe(true);
  });

  it('does not use a newer policy for a different vehicle sharing the same visible suffix and owner', () => {
    const old = doc('old', { doc_type: 'motor_insurance', vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64), issue_date: '2025-01-01', expiry_date: '2026-01-01' });
    const other = doc('other', { doc_type: 'motor_insurance', vehicle_reg: '1234', vehicle_match_key: 'b'.repeat(64), issue_date: '2026-01-01', expiry_date: '2027-01-01' });
    expect(actions([old, other]).filter((action) => action.kind === 'overdue')).toHaveLength(1);
    const renewed = { ...other, fields: { ...other.fields, vehicle_match_key: old.fields.vehicle_match_key } };
    expect(actions([old, renewed]).some((action) => action.kind === 'overdue')).toBe(false);
    const unkeyed = [old, other].map((document) => ({ ...document, fields: { ...document.fields, vehicle_match_key: null } }));
    expect(actions(unkeyed).some((action) => action.kind === 'overdue')).toBe(true);
  });

  it('does not treat unknown expiry, blurry scans, failed jobs or a different owner as evidence', () => {
    const result = actions([
      doc('unknown', { expiry_date: null }), doc('blur', { confidence: 0.69 }),
      doc('unreviewed', {}, { status: 'needs_review' }),
      doc('failed', {}, { status: 'failed' }), doc('other', {}, { userId: 'another-user' }),
    ]);
    expect(result).toEqual([]);
  });
});

describe('premium due actions and payment cycles', () => {
  const policy = doc('policy', { expiry_date: '2027-03-01' });
  const notice = doc('notice', { doc_type: 'renewal_notice', issue_date: '2026-11-01', expiry_date: null, due_date: '2026-11-25' }, { sourceType: 'gmail' });
  const receipt = doc('receipt', { doc_type: 'premium_receipt', issue_date: '2026-11-10', expiry_date: null }, { sourceType: 'gmail' });

  it('does not create a payment claim from a record still waiting for manual review', () => {
    expect(actions([{ ...notice, status: 'needs_review' }]).some((action) => action.kind === 'payment_due')).toBe(false);
  });

  it('includes the amount, Indian date, notice evidence and suggested next step', () => {
    const result = actions([policy, notice], { members: [father] }).find((action) => action.kind === 'payment_due')!;
    expect(result.severity).toBe('critical');
    expect(result.suggestedNextStep).toContain('₹18,420');
    expect(result.suggestedNextStep).toContain('25/11/2026');
    expect(result.evidenceItemIds).toEqual(['notice']);
    expect(result.titleHi).toMatch(/[\u0900-\u097f]/);
  });

  it.each([[46, null], [45, 'warn'], [8, 'warn'], [7, 'critical'], [0, 'critical'], [-1, 'critical']] as const)('handles the %i-day payment boundary', (days, severity) => {
    const result = actions([policy, { ...notice, fields: { ...notice.fields, due_date: expiry(days) } }]).filter((action) => action.kind === 'payment_due');
    expect(result.map((action) => action.severity)).toEqual(severity ? [severity] : []);
  });

  it('removes payment due only for a same-cycle receipt with the requested amount and currency', () => {
    expect(actions([policy, notice, receipt]).some((action) => action.kind === 'payment_due')).toBe(false);
    for (const fields of [
      { issue_date: '2026-01-01' }, { issue_date: null }, { issue_date: '2026-11-22' },
      { amount: { value: 18000, currency: 'INR' } }, { amount: { value: 18420, currency: 'USD' } },
    ]) expect(actions([policy, notice, { ...receipt, fields: { ...receipt.fields, ...fields } }]).some((action) => action.kind === 'payment_due')).toBe(true);
    expect(actions([policy, { ...notice, fields: { ...notice.fields, issue_date: null } }, receipt]).some((action) => action.kind === 'payment_due')).toBe(false);
  });

  it.each([[-365, true], [-91, true], [-90, false], [0, false], [30, false], [31, true]] as const)(
    'uses an explicit due-date anchor when notice issue date is absent: receipt offset %i days', (offset, remainsDue) => {
      const dueDate = '2026-10-01';
      const issued = new Date(Date.parse(`${dueDate}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
      const anchoredNotice = { ...notice, fields: { ...notice.fields, issue_date: null, due_date: dueDate } };
      const datedReceipt = { ...receipt, fields: { ...receipt.fields, issue_date: issued } };
      expect(actions([policy, anchoredNotice, datedReceipt]).some((action) => action.kind === 'payment_due')).toBe(remainsDue);
    },
  );

  it('keeps payment due for missing receipt dates or amount/currency differences even with an explicit notice anchor', () => {
    const anchoredNotice = { ...notice, fields: { ...notice.fields, issue_date: null } };
    for (const fields of [
      { issue_date: null }, { amount: { value: 18000, currency: 'INR' } }, { amount: { value: 18420, currency: 'USD' } },
    ]) expect(actions([policy, anchoredNotice, { ...receipt, fields: { ...receipt.fields, ...fields } }]).some((action) => action.kind === 'payment_due')).toBe(true);
  });

  it('does not let a due-date anchor override a known notice issue date', () => {
    const beforeNotice = { ...receipt, fields: { ...receipt.fields, issue_date: '2026-10-31' } };
    expect(actions([policy, notice, beforeNotice]).some((action) => action.kind === 'payment_due')).toBe(true);
  });

  it('does not use receipts from another policy or currency to claim payment', () => {
    const unrelated = { ...receipt, fields: { ...receipt.fields, reference_last4: '9999' } };
    expect(actions([policy, notice, unrelated]).some((action) => action.kind === 'payment_due')).toBe(true);
  });
});

describe('coverage gaps and action priority', () => {
  it('uses the fortieth birthday boundary and excludes unknown date of birth', () => {
    const atForty = { ...father, dateOfBirth: '1986-11-21' };
    const almostForty = { ...mother, dateOfBirth: '1986-11-22' };
    const unknown = { ...father, id: 'unknown', dateOfBirth: null };
    expect(ageOn(atForty.dateOfBirth, TODAY)).toBe(40);
    const result = actions([], { members: [atForty, almostForty, unknown] });
    expect(result.map((action) => action.memberId)).toEqual([father.id]);
    expect(result[0]?.severity).toBe('critical');
    expect(result[0]?.detail).toContain('connected records');
  });

  it('recognizes verified floater coverage for each covered member', () => {
    const floater = doc('floater', { expiry_date: '2027-01-01' }, { coveredMemberIds: [father.id, mother.id] });
    expect(actions([floater], { members: [father, mother] }).filter((action) => action.kind === 'missing')).toEqual([]);
    for (const candidate of [
      { ...floater, status: 'needs_review' },
      { ...floater, fields: { ...floater.fields, expiry_date: '2026-11-20' } },
      { ...floater, fields: { ...floater.fields, expiry_date: null } },
      { ...floater, fields: { ...floater.fields, issue_date: '2026-12-01' } },
    ]) expect(actions([candidate], { members: [father, mother] }).filter((action) => action.kind === 'missing')).toHaveLength(2);
  });

  it('does not treat an issued policy as current coverage before its explicit coverage start', () => {
    const future = doc('future-cover', {
      issue_date: '2026-11-15', coverage_start_date: '2027-01-01', expiry_date: '2027-12-31',
    });
    expect(currentCoverage(future, TODAY)).toBe(false);
    expect(actions([future], { members: [father] }).filter((action) => action.kind === 'missing')).toHaveLength(1);
    expect(currentCoverage(future, '2027-01-01')).toBe(true);
    // A documented effective date takes precedence over a later paperwork issue date.
    expect(currentCoverage(doc('effective', {
      issue_date: '2026-12-01', coverage_start_date: '2026-11-01', expiry_date: '2027-10-31',
    }), TODAY)).toBe(true);
  });

  it('creates one insurance and one PUC gap per normalized registration, even with duplicate RC files', () => {
    const rc = doc('rc', { doc_type: 'rc', vehicle_reg: 'KA 01 AB 1234', expiry_date: '2030-01-01' });
    const duplicate = doc('rc-copy', { doc_type: 'rc', vehicle_reg: 'KA01AB1234', expiry_date: '2030-01-01' });
    const result = actions([rc, duplicate]).filter((action) => action.kind === 'missing');
    expect(result).toHaveLength(2);
    expect(new Set(result.map((action) => action.dedupeKey)).size).toBe(2);
    expect(result.every((action) => action.evidenceItemIds.length === 2)).toBe(true);
    const insurance = doc('motor', { doc_type: 'motor_insurance', vehicle_reg: 'KA-01-AB-1234', expiry_date: '2027-02-01' });
    const puc = doc('puc', { doc_type: 'puc', vehicle_reg: 'KA01AB1234', expiry_date: '2027-02-01' });
    expect(actions([rc, duplicate, insurance, puc]).filter((action) => action.kind === 'missing')).toEqual([]);
    expect(actions([rc, insurance]).filter((action) => action.kind === 'missing')[0]?.dedupeKey).toContain(':puc:');
  });

  it('keeps separate gap identities when two private vehicle keys share the same visible suffix', () => {
    const first = { vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64), expiry_date: '2030-01-01' };
    const second = { ...first, vehicle_match_key: 'b'.repeat(64) };
    const rcs = [doc('rc-a', { ...first, doc_type: 'rc' }), doc('rc-b', { ...second, doc_type: 'rc' })];
    const gaps = actions(rcs).filter((action) => action.kind === 'missing');
    expect(gaps).toHaveLength(4);
    expect(new Set(gaps.map((action) => action.dedupeKey)).size).toBe(4);
    expect(gaps.every((action) => action.facts.en.vehicle === 'vehicle ending 1234')).toBe(true);
    expect(gaps.every((action) => action.titleHi.includes('1234'))).toBe(true);
    expect(JSON.stringify(gaps)).not.toContain(first.vehicle_match_key);
    expect(JSON.stringify(gaps)).not.toContain(second.vehicle_match_key);

    const coverage = [doc('motor-a', { ...first, doc_type: 'motor_insurance' }), doc('puc-a', { ...first, doc_type: 'puc' })];
    const remaining = actions([...rcs, ...coverage]).filter((action) => action.kind === 'missing');
    expect(remaining).toHaveLength(2);
    expect(remaining.every((action) => action.evidenceItemIds.join() === 'rc-b')).toBe(true);
    expect(remaining.map((action) => action.dedupeKey)).toEqual(gaps.filter((action) => action.evidenceItemIds.includes('rc-b')).map((action) => action.dedupeKey));
  });

  it('matches full transient plates without suffix collisions and displays only their last four', () => {
    const rcs = [doc('rc-a', { doc_type: 'rc', vehicle_reg: 'KA01AB1234', expiry_date: '2030-01-01' }),
      doc('rc-b', { doc_type: 'rc', vehicle_reg: 'MH02CD1234', expiry_date: '2030-01-01' })];
    const insured = doc('motor-a', { doc_type: 'motor_insurance', vehicle_reg: 'KA 01 AB 1234', expiry_date: '2030-01-01' });
    const gaps = actions([...rcs, insured]).filter((action) => action.kind === 'missing');
    expect(gaps.filter((action) => action.dedupeKey.includes(':motor_insurance:'))).toEqual([
      expect.objectContaining({ evidenceItemIds: ['rc-b'], facts: expect.objectContaining({ en: expect.objectContaining({ vehicle: 'vehicle ending 1234' }) }) }),
    ]);
    expect(JSON.stringify(gaps)).not.toMatch(/KA01AB1234|MH02CD1234/);

    const bharat = doc('rc-bh', { doc_type: 'rc', vehicle_reg: '22 BH 1234 AA', expiry_date: '2030-01-01' });
    const bharatPolicy = doc('motor-bh', { doc_type: 'motor_insurance', vehicle_reg: '22BH1234AA', expiry_date: '2030-01-01' });
    const bhGaps = actions([bharat, bharatPolicy]).filter((action) => action.kind === 'missing');
    expect(bhGaps).toHaveLength(1);
    expect(bhGaps[0]?.dedupeKey).toContain(':puc:');
    expect(bhGaps[0]?.facts.en.vehicle).toBe('vehicle ending 34AA');
  });

  it('does not infer a vehicle identity from an unkeyed registration suffix', () => {
    const rc = doc('rc', { doc_type: 'rc', vehicle_reg: '1234', expiry_date: '2030-01-01' });
    expect(actions([rc]).filter((action) => action.kind === 'missing')).toEqual([]);
  });

  it('defers missing-record claims during incomplete sync and excludes disconnected sources', () => {
    const rc = doc('rc', { doc_type: 'rc', vehicle_reg: 'KA01AB1234', expiry_date: '2030-01-01' });
    expect(actions([rc], { members: [father], deferGaps: true })).toEqual([]);
    expect(generateActions({ userId: USER, today: TODAY, members: [], documents: [{ ...rc, inScope: false }], links: [] })).toEqual([]);
  });

  it('orders critical actions first, then due dates and stable keys', () => {
    const documents = [doc('warn', { expiry_date: expiry(30) }), doc('critical', { expiry_date: expiry(3) })];
    const result = actions(documents, { members: [mother] });
    expect(result.map((action) => action.kind)).toEqual(['expiring', 'missing', 'expiring']);
    expect(result.map((action) => action.severity)).toEqual(['critical', 'critical', 'warn']);
    expect(actions([...documents].reverse(), { members: [mother] }).map((action) => action.dedupeKey)).toEqual(result.map((action) => action.dedupeKey));
  });

  it('uses India calendar days even around the UTC date boundary', () => {
    expect(indianToday(new Date('2026-11-20T19:00:00Z'))).toBe('2026-11-21');
  });
});

describe('stored cross-source conflicts', () => {
  it('shows a receipt amount conflict when the notice has an explicit due date but no issue date', () => {
    const policy = doc('policy', { expiry_date: '2027-03-01' });
    const notice = doc('notice', { doc_type: 'renewal_notice', expiry_date: null, issue_date: null, due_date: '2026-11-25' }, { sourceType: 'gmail' });
    const receipt = doc('receipt', { doc_type: 'premium_receipt', issue_date: '2026-11-10', expiry_date: null, amount: { value: 18000, currency: 'INR' } }, { sourceType: 'gmail' });
    const result = actions([policy, notice, receipt]);
    const conflicts = result.filter((action) => action.kind === 'mismatch');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.evidenceItemIds).toEqual(['notice', 'receipt']);
    expect(conflicts[0]?.detail).toContain('₹18,000');
    expect(conflicts[0]?.detail).toContain('₹18,420');
    expect(result.some((action) => action.kind === 'payment_due')).toBe(true);
  });

  it('makes date and amount mismatch actions with both evidence items', () => {
    const policy = doc('policy', { expiry_date: '2026-12-12' });
    const notice = doc('notice', { doc_type: 'renewal_notice', expiry_date: '2026-12-14', issue_date: '2026-11-01', due_date: '2026-12-01' }, { sourceType: 'gmail' });
    const receipt = doc('receipt', { doc_type: 'premium_receipt', issue_date: '2026-11-10', expiry_date: null, amount: { value: 18000, currency: 'INR' } }, { sourceType: 'gmail' });
    const documents = [policy, notice, receipt];
    const result = actions(documents).filter((action) => action.kind === 'mismatch');
    expect(result).toHaveLength(2);
    expect(result.every((action) => action.evidenceItemIds.length === 2 && action.severity === 'warn')).toBe(true);
    expect(result.map((action) => action.detail).join(' ')).toContain('12/12/2026');
    expect(result.map((action) => action.detail).join(' ')).toContain('₹18,000');
    const links = buildLinks(documents);
    expect(actions(documents, { links: [...links, ...links] }).filter((action) => action.kind === 'mismatch')).toHaveLength(2);
  });

  it('does not manufacture mismatches for uncertain records or different currencies', () => {
    const policy = doc('policy');
    const notice = doc('notice', { doc_type: 'renewal_notice', expiry_date: '2026-12-14', issue_date: '2026-11-01' }, { sourceType: 'gmail', status: 'needs_review' });
    const receipt = doc('receipt', { doc_type: 'premium_receipt', issue_date: '2026-11-10', expiry_date: null, amount: { value: 18000, currency: 'USD' } }, { sourceType: 'gmail' });
    expect(actions([policy, notice, receipt]).filter((action) => action.kind === 'mismatch')).toEqual([]);
  });
});
