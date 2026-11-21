import { describe, expect, it } from 'vitest';
import { learningHintSchema, type LearnedFieldRule } from '@caredesk/shared';
import { applyLearnedRules, learnRuleFromCorrection, normalizeProvider, senderDomain } from './rule-engine';

function rule(overrides: Partial<LearnedFieldRule> = {}): LearnedFieldRule {
  return { id: 'rule-1', userId: 'owner', scopeType: 'provider', scopeKey: 'synthetic assurance',
    field: 'expiry_date', label: 'Protection checkpoint', page: null, line: null, supportCount: 1, ...overrides };
}

describe('local learned source-label rules', () => {
  it('learns only a template and applies a fresh date to a different document', () => {
    const learned = learnRuleFromCorrection({ provider: 'Synthetic Assurance', text: 'Protection checkpoint: 12th December 2026',
      hint: { field: 'expiry_date', label: 'Protection checkpoint' }, correctedValue: '2026-12-12' });
    expect(learned).toEqual({ scopeType: 'provider', scopeKey: 'synthetic assurance', field: 'expiry_date',
      label: 'Protection checkpoint', page: null, line: null });
    expect(JSON.stringify(learned)).not.toContain('2026');
    const result = applyLearnedRules('Protection checkpoint: २५ दिसंबर २०२८', [rule()], { provider: 'Synthetic Assurance' });
    expect(result.patch.expiry_date).toBe('2028-12-25');
    expect(result.evidence).toEqual([{ field: 'expiry_date', quote: 'Protection checkpoint: २५ दिसंबर २०२८', page: null, line: 1 }]);
  });

  it('requires the corrected value to be uniquely supported by the labelled current source', () => {
    const common = { provider: 'Synthetic Assurance', hint: { field: 'expiry_date' as const, label: 'Protection checkpoint' }, correctedValue: '2026-12-12' };
    expect(learnRuleFromCorrection({ ...common, text: 'Protection checkpoint: 13/12/2026' })).toBeNull();
    expect(learnRuleFromCorrection({ ...common, text: 'Unrelated number: 12/12/2026' })).toBeNull();
    expect(learnRuleFromCorrection({ ...common, text: 'Protection checkpoint: 12/12/2026\nProtection checkpoint: 13/12/2026' })).toBeNull();
    expect(learnRuleFromCorrection({ ...common, text: 'Protection checkpoint: 12/12/2026 or 13/12/2026' })).toBeNull();
  });

  it('does not apply rules outside their exact normalized provider or sender domain', () => {
    const text = 'Protection checkpoint: 12/12/2028';
    expect(applyLearnedRules(text, [rule()], { provider: 'Another Assurance' }).patch).toEqual({});
    expect(applyLearnedRules(text, [rule({ scopeType: 'sender', scopeKey: 'insurer.example' })], { sender: 'Notice <mail@insurer.example>' }).patch.expiry_date).toBe('2028-12-12');
    for (const sender of ['mail@sub.insurer.example', 'mail@insurer.example.evil.test', 'a@insurer.example,b@elsewhere.test']) {
      expect(applyLearnedRules(text, [rule({ scopeType: 'sender', scopeKey: 'insurer.example' })], { sender }).patch).toEqual({});
    }
  });

  it('applies fresh Indian amounts, names and vehicle registrations without reusing a training literal', () => {
    const rules = [rule({ id: 'amount', field: 'amount', label: 'Settlement figure' }),
      rule({ id: 'name', field: 'person_name', label: 'Covered holder' }),
      rule({ id: 'vehicle', field: 'vehicle_reg', label: 'Asset plate' })];
    const result = applyLearnedRules('Settlement figure: Rs. 1.25 lakh\nCovered holder: सावित्री देवी\nAsset plate: KA 01 AB 1234', rules, { provider: 'Synthetic Assurance' });
    expect(result.patch).toMatchObject({ amount: { value: 125000, currency: 'INR' }, person_name: 'सावित्री देवी', vehicle_reg: 'KA01AB1234' });
    expect(result.appliedRuleIds).toEqual(['amount', 'name', 'vehicle']);
  });

  it('marks conflicting and malformed current candidates for review', () => {
    const conflicting = applyLearnedRules('Protection checkpoint: 12/12/2028\nProtection checkpoint: 13/12/2028', [rule()], { provider: 'Synthetic Assurance' });
    expect(conflicting.patch).toEqual({});
    expect(conflicting.reviewReasons).toContain('learned_rule_conflict_expiry_date');
    expect(applyLearnedRules('Protection checkpoint: 31/02/2028', [rule()], { provider: 'Synthetic Assurance' }).reviewReasons).toContain('learned_rule_unreadable_expiry_date');
  });

  it('compares full identifiers before masking and exposes only a last-four extracted field', () => {
    const references = [rule({ field: 'reference_last4', label: 'Contract tag' })];
    const result = applyLearnedRules('Contract tag: ABC-991234', references, { provider: 'Synthetic Assurance' });
    expect(result.patch.reference_last4).toBe('1234');
    expect(result.identities?.reference_last4).toBe('ABC991234');
    expect(JSON.stringify(result.evidence)).not.toContain('991234');
    expect(applyLearnedRules('Contract tag: ABC-991234\nContract tag: DEF-881234', references, { provider: 'Synthetic Assurance' }).patch).toEqual({});
  });

  it('does not confuse a short label with another field or historical section', () => {
    expect(applyLearnedRules('Nominee name: Ramesh Kumar', [rule({ field: 'person_name', label: 'Name' })], { provider: 'Synthetic Assurance' }).patch).toEqual({});
    expect(applyLearnedRules('Previous policy\nProtection checkpoint: 12/12/2020', [rule()], { provider: 'Synthetic Assurance' }).patch).toEqual({});
    const source = 'Previous policy\nProtection checkpoint: 12/12/2020\nCurrent policy\nProtection checkpoint: 15/12/2028';
    expect(applyLearnedRules(source, [rule()], { provider: 'Synthetic Assurance' }).patch.expiry_date).toBe('2028-12-15');
    expect(applyLearnedRules('पुरानी पॉलिसी\nProtection checkpoint: 12/12/2020\nनई पॉलिसी\nProtection checkpoint: 15/12/2028', [rule()], { provider: 'Synthetic Assurance' }).patch.expiry_date).toBe('2028-12-15');
  });

  it('uses page/line only as corroborated metadata and still follows a moved label', () => {
    const ruleWithPosition = rule({ page: 1, line: 2 });
    const locations = [{ page: 3, line: 9, text: 'Protection checkpoint: 12/12/2028' }];
    const result = applyLearnedRules('Protection checkpoint: 12/12/2028', [ruleWithPosition], { provider: 'Synthetic Assurance', locations });
    expect(result.evidence[0]).toMatchObject({ page: 3, line: 9 });
    expect(learnRuleFromCorrection({ provider: 'Synthetic Assurance', text: locations[0]!.text, locations,
      hint: { field: 'expiry_date', label: 'Protection checkpoint', page: 1, line: 2 }, correctedValue: '2028-12-12' })).toBeNull();
  });

  it('does not apply deleted rules or an unobserved template', () => {
    expect(applyLearnedRules('Protection checkpoint: 12/12/2028', [], { provider: 'Synthetic Assurance' }).patch).toEqual({});
    expect(applyLearnedRules('Protection checkpoint: 12/12/2028', [rule({ supportCount: 0 })], { provider: 'Synthetic Assurance' }).patch).toEqual({});
  });

  it('rejects value-bearing labels and unsafe scope identifiers', () => {
    for (const label of ['Policy 123456789', 'Deadline: 12/12/2026', 'Name\nphone']) {
      expect(learningHintSchema.safeParse({ field: 'expiry_date', label }).success).toBe(false);
    }
    expect(normalizeProvider('Policy number ABC123456789')).toBeNull();
    expect(senderDomain('Notice <mail@insurer.example>')).toBe('insurer.example');
    expect(senderDomain('mail@insurer.example\r\nBcc: attacker@example.test')).toBeNull();
  });
});
