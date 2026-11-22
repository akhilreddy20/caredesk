import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { LocalRulesExtractor } from './local-rules.extractor';
import { classifyDocument } from './classifier';
import { learnRuleFromCorrection } from '../corrections/rule-engine';
import { textLocations } from '../ingestion/content-reader';

describe('comparable local evaluation modes', () => {
  const extractor = new LocalRulesExtractor(new ConfigService());
  const text = 'Health insurance policy\nProvider: Star Health\nName of Proposer: Ramesh Kumar\nPolicy End Date: 31/12/2026\nTotal Premium Including GST: INR 18420';
  const input = { kind: 'text' as const, title: 'Policy', sourceType: 'drive' as const, mimeType: 'text/plain', text };

  it('can withhold provider anchors while leaving production defaults unchanged', async () => {
    const prepared = await extractor.prepare(input);
    const generic = extractor.fromPrepared(prepared, { ...input, providerProfiles: false });
    const profiles = extractor.fromPrepared(prepared, { ...input, providerProfiles: true });
    const normal = extractor.fromPrepared(prepared, input);
    expect(generic.data).toMatchObject({ person_name: null, expiry_date: null, amount: null, processing: { providerProfile: null } });
    expect(profiles.data).toMatchObject({ person_name: 'Ramesh Kumar', expiry_date: '2026-12-31', amount: { value: 18420, currency: 'INR' }, processing: { providerProfile: 'star-health' } });
    expect(normal).toEqual(profiles);
  });

  it('disables sender profile influence in the generic classification mode', () => {
    const text = 'Health insurance policy';
    expect(classifyDocument(text, 'notice@starhealth.in').method).toBe('sender_keywords');
    const result = classifyDocument(text, 'notice@starhealth.in', 0.7, { providerProfiles: false });
    expect(result.method).toBe('keywords');
    expect(result.scores).toEqual({ health_insurance: 6 });
  });

  it('learns a label from one sender document and reads a different date in the next', async () => {
    const sender = 'notice@suraksha.example';
    const teaching = 'Health insurance policy\nInsured person: Ramesh Kumar\nCover checkpoint: 25/01/2027';
    const next = 'Health insurance policy\nInsured person: Ramesh Kumar\nCover checkpoint: 25/07/2027';
    const hint = { field: 'expiry_date' as const, label: 'Cover checkpoint' };
    const learned = learnRuleFromCorrection({ text: teaching, sender, hint, correctedValue: '2027-01-25', locations: textLocations(teaching) });
    expect(learned).toMatchObject({ scopeType: 'sender', scopeKey: 'suraksha.example' });
    const rule = { ...learned!, id: 'demo-rule', userId: 'demo', supportCount: 1 };
    const nextInput = { ...input, sourceType: 'gmail' as const, sender, text: next };
    const before = await extractor.extract(nextInput);
    const after = await extractor.extract({ ...nextInput, learnedRules: [rule] });
    expect(before.data.expiry_date).toBeNull();
    expect(after.data.expiry_date).toBe('2027-07-25');
    expect(after.data.processing?.appliedRuleIds).toEqual(['demo-rule']);
    expect(JSON.stringify(rule)).not.toContain('2027-01-25');
  });
});
