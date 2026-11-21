import { describe, expect, it } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { LearnedFieldRule } from '@caredesk/shared';
import { identifyProvider, PROVIDER_PROFILES, exactSenderDomain } from './provider-profiles';
import { classifyDocument, logisticPrediction } from './classifier';
import { parseDocumentText } from './text-parser';
import { LocalRulesExtractor } from './local-rules.extractor';
import type { LocalOcrService } from './local-ocr.service';

const health = 'Health insurance policy\nProvider: Star Health\nInsured person: Ramesh Kumar\n';
const extract = (text: string, learnedRules: LearnedFieldRule[] = []) => new LocalRulesExtractor(new ConfigService()).extract({
  kind: 'text', text, title: 'Untrusted filename', sourceType: 'drive', mimeType: 'text/plain', learnedRules,
});
const learned = (field: LearnedFieldRule['field'], label: string, id = 'rule-1'): LearnedFieldRule => ({
  id, userId: 'synthetic', scopeType: 'provider', scopeKey: 'star health', field, label, page: null, line: null, supportCount: 5,
});

describe('local layered classification', () => {
  it('includes distinct insurer, bank, utility and transport profiles', () => {
    expect(PROVIDER_PROFILES.map((profile) => profile.id)).toEqual(expect.arrayContaining(['star-health', 'hdfc-ergo', 'lic', 'sbi-bank', 'bescom', 'parivahan']));
  });
  it('uses exact sender domains and refuses a display-name, suffix or unlisted subdomain', () => {
    expect(identifyProvider('A short message', 'Renewals <notice@starhealth.in>').profile?.id).toBe('star-health');
    for (const sender of ['Star Health <agent@evil.test>', 'agent@starhealth.in.evil.test', 'agent@mail.starhealth.in']) expect(identifyProvider('', sender).profile).toBeNull();
    expect(exactSenderDomain('a@starhealth.in, b@evil.test')).toBeNull();
    expect(exactSenderDomain('a@starhealth.in\nBcc: b@evil.test')).toBeNull();
  });
  it('does not identify a document from its sender alone', () => {
    expect(classifyDocument('Hello', 'notice@starhealth.in').type).toBe('other');
    expect(classifyDocument('Account update', 'notice@sbi.co.in').type).toBe('other');
  });
  it('does not apply a sender template when an explicit different provider is named', () => {
    expect(identifyProvider('Provider: Different Insurer', 'notice@starhealth.in').profile).toBeNull();
  });
  it('uses a receipt/notice heading while preserving the underlying product only as evidence', () => {
    expect(classifyDocument('Premium receipt\nHealth insurance policy').type).toBe('premium_receipt');
    expect(classifyDocument('Renewal reminder\nHealth insurance policy').type).toBe('renewal_notice');
  });
  it('leaves contradictory strong document classes under review', () => {
    expect(classifyDocument('Health insurance policy\nDriving licence').reasons).toContain('ambiguous_doc_type');
    expect(classifyDocument('Premium receipt\nRenewal reminder').type).toBe('other');
  });
  it('applies the configured threshold even to a strong explicit heading', () => {
    expect(classifyDocument('Health insurance policy', undefined, 0.99).type).toBe('other');
    expect(classifyDocument('Premium receipt', undefined, 0.99).type).toBe('other');
  });
  it('uses real locally trained TF-IDF/logistic regression as a separated tie-breaker', () => {
    const text = 'Cashless inpatient hospital admission reimbursement medical expenses';
    const prediction = logisticPrediction(text);
    expect(prediction.type).toBe('health_insurance');
    expect(prediction.matchedTerms).toBeGreaterThan(3);
    const classified = classifyDocument(text);
    expect(classified).toMatchObject({ type: 'health_insurance', method: 'tfidf_logistic' });
    expect(classified.confidence).toBeGreaterThanOrEqual(0.7);
  });
  it('does not classify unrelated office text as paperwork', () => {
    expect(classifyDocument('Office lunch birthday invitation next Tuesday').type).toBe('other');
  });
});

describe('provider anchors, nearest date roles and source positions', () => {
  it('tries a provider profile before generic anchors', async () => {
    const result = await extract('Health insurance policy\nProvider: Star Health\nName of Proposer: Ramesh Kumar\nPolicy End Date: 12th December 2026\nTotal Premium Including GST: INR 1.25 lakh');
    expect(result.data).toMatchObject({ person_name: 'Ramesh Kumar', expiry_date: '2026-12-12', amount: { value: 125000, currency: 'INR' }, processing: { providerProfile: 'star-health' } });
    expect(result.reviewReasons).toEqual([]);
  });
  it('retains generic fallback when a profile has no matching custom label', async () => {
    expect((await extract(health + 'Valid till: 12 Dec 2026')).data.expiry_date).toBe('2026-12-12');
  });
  it('supports provider identity from a configured sender and retains the actual source header evidence', () => {
    const source = 'From: renewals@starhealth.in\nHealth insurance policy\nInsured person: Ramesh Kumar\nPolicy End Date: 31/12/2026';
    const result = parseDocumentText(source, { sender: 'renewals@starhealth.in' });
    expect(result.data.provider).toBe('Star Health');
    expect(result.data.evidence.find((entry) => entry.field === 'provider')).toMatchObject({ quote: 'From: renewals@starhealth.in', page: null, line: 1 });
  });
  it('keeps expiry, payment and issue dates beside their own labels in a shared row', async () => {
    const result = await extract(health + 'Issue date: 12/12/2025 Expiry: 12/12/2026 Due date: 05/12/2026');
    expect(result.data).toMatchObject({ issue_date: '2025-12-12', expiry_date: '2026-12-12', due_date: '2026-12-05' });
    expect(result.reviewReasons).toEqual([]);
  });
  it('flags profile/generic disagreement instead of choosing the preferred value silently', async () => {
    const result = await extract(health + 'Policy End Date: 12/12/2026\nExpiry date: 13/12/2026');
    expect(result.data.expiry_date).toBeNull(); expect(result.reviewReasons).toContain('ambiguous_expiry_date');
  });
  it('maps explicit policy periods and never calculates the end from duration', async () => {
    const result = await extract(health + 'Policy period: 01/01/2026 to 31/12/2026');
    expect(result.data).toMatchObject({ coverage_start_date: '2026-01-01', expiry_date: '2026-12-31' });
    expect(result.reviewReasons).toEqual([]);
    const unresolved = await extract(health + 'Policy period: one year');
    expect(unresolved.data.expiry_date).toBeNull(); expect(unresolved.reviewReasons).toContain('unparsed_coverage_period');
  });
  it('retains true PDF pages and line positions supplied by the reader', async () => {
    const text = health + 'Expiry date: 12/12/2026';
    const result = await new LocalRulesExtractor(new ConfigService()).extract({ kind: 'text', text, title: 'Policy', sourceType: 'drive', mimeType: 'application/pdf',
      locations: text.trim().split('\n').map((line, index) => ({ text: line, page: 2, line: index + 1 })) });
    expect(result.data.evidence.find((entry) => entry.field === 'expiry_date')).toMatchObject({ page: 2, line: 4 });
    expect(result.data.evidence.every((entry) => entry.page === 2 && Number.isInteger(entry.line))).toBe(true);
    expect(result.data.processing).toMatchObject({ engine: 'local_rules', ocrConfidence: null, candidateAgreement: 1 });
  });
  it('requires review when a critical evidence line has poor OCR despite a high page average', async () => {
    const text = health + 'Expiry date: 12/12/2026';
    const ocr = { recognize: async () => ({ text, confidence: 0.98, complete: true, reviewReasons: [],
      locations: text.split('\n').map((line, index) => ({ text: line, page: 1, line: index + 1, ocrConfidence: index === 3 ? 0.45 : 0.98 })) }) };
    const result = await new LocalRulesExtractor(new ConfigService(), ocr as unknown as LocalOcrService).extract({ kind: 'image', title: 'Policy', sourceType: 'drive', mimeType: 'image/png' });
    expect(result.data.confidence).toBeLessThan(0.7);
    expect(result.data.processing?.ocrConfidence).toBe(0.45);
    expect(result.data.evidence.find((entry) => entry.field === 'expiry_date')?.ocrConfidence).toBe(0.45);
    expect(result.reviewReasons).toContain('low_confidence');
  });
  it.each(['जनवरी', 'फरवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'])('reads Hindi month %s from its label', async (month) => {
    expect((await extract(health + `समाप्ति तिथि: १२ ${month} २०२६`)).data.expiry_date).toMatch(/^2026-\d{2}-12$/u);
  });
});

describe('learned anchors in the one local extractor', () => {
  it('uses the new value from an approved provider label, not a stored corrected value', async () => {
    const rule = learned('expiry_date', 'Protection close');
    const result = await extract(health + 'Protection close: 31/12/2027', [rule]);
    expect(result.data.expiry_date).toBe('2027-12-31');
    expect(result.data.processing?.appliedRuleIds).toEqual(['rule-1']);
    expect(result.reviewReasons).toEqual([]);
  });
  it('flags a learned value conflicting with an explicit current generic value', async () => {
    const result = await extract(health + 'Protection close: 31/12/2027\nExpiry date: 31/12/2026', [learned('expiry_date', 'Protection close')]);
    expect(result.data.expiry_date).toBeNull(); expect(result.reviewReasons).toContain('learned_rule_conflict_expiry_date');
  });
  it('catches full-reference collisions across learned and generic labels before truncation', async () => {
    const result = await extract(health + 'Expiry date: 31/12/2026\nPolicy number: FIRST-4321\nContract tag: SECOND-4321', [learned('reference_last4', 'Contract tag')]);
    expect(result.data.reference_last4).toBeNull(); expect(result.reviewReasons).toContain('learned_rule_conflict_reference_last4');
  });
  it('masks custom identifiers in retained source excerpts as well as fields/evidence', async () => {
    const result = await extract(health + 'Expiry date: 31/12/2026\nContract tag: SYNTHETIC-76544321', [learned('reference_last4', 'Contract tag')]);
    expect(result.data.reference_last4).toBe('4321');
    expect(result.sourceText).toContain('Contract tag: ••••4321');
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-76544321');
  });
});
