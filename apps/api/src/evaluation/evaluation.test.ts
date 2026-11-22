import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluationReportSchema } from '@caredesk/shared';
import { readEvaluationReport } from './evaluation.service';
import { EVALUATION_RUNTIME_FILES, evaluationRuntimeFingerprint } from './evaluation-fingerprint';

const hash = 'a'.repeat(64);
const score = (correct: number, total: number) => ({ correct, total, accuracy: correct / total });
function report() {
  return { schemaVersion: 1, synthetic: true, generatedAt: '2026-11-22T00:00:00.000Z', fixtureDate: '2026-11-21',
    fixtureSetHash: hash, runtimeFingerprint: hash, documentCount: 16, fieldCount: 10,
    groups: { main: 8, scans: 2, providerProfiles: 2, correctionHoldout: 4 },
    benchmarkConfiguration: { classificationThreshold: 0.7, personMatchThreshold: 0.82, personMatchMargin: 0.06,
      ocrEnabled: true, ocrLanguages: ['eng', 'hin'], ocrMaxPages: 10, maxInputChars: 40000 },
    comparison: ['generic', 'profiles', 'corrected'].map((mode) => ({ mode, label: mode,
      fieldAccuracy: score(144, 160), docTypeAccuracy: score(15, 16), personAssignmentAccuracy: score(15, 16),
      needsReview: { count: 4, total: 16, rate: 0.25 }, failedDocuments: 0, msPerDocument: 12 })),
    corrections: { teachingCount: 5, heldOutCount: 4, provider: 'Synthetic Provider', trainingExcluded: true },
    aiTransfer: { bytes: 0, scope: 'this_fixture_run', networkAttempts: 0, guardInstalled: true },
    correctionDemo: { field: 'expiry_date', sender: 'notice@provider.example', provider: 'Synthetic Provider', scope: 'provider',
      before: null, corrected: '2027-01-25', nextBefore: null, nextAfter: '2027-07-25', nextExpected: '2027-07-25',
      success: true, learnedLiteralValue: false },
    limitations: ['Synthetic fixtures are not a production accuracy estimate.'] };
}

const folders: string[] = [];
function folder() { const path = mkdtempSync(join(tmpdir(), 'caredesk-evaluation-')); folders.push(path); return path; }
afterEach(() => { folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })); vi.restoreAllMocks(); });

describe('synthetic evaluation report boundary', () => {
  it('returns only a valid locally measured report without requesting a network service', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Network forbidden'); });
    const path = join(folder(), 'fixtures-report.json'); writeFileSync(path, JSON.stringify(report()));
    expect(readEvaluationReport(path, () => hash)).toEqual({ status: 'available', report: report() });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('reports missing data without invented metrics', () => {
    expect(readEvaluationReport(join(folder(), 'missing.json'), () => hash)).toEqual({ status: 'unavailable', reason: 'report_missing' });
  });
  it('rejects broken JSON and files above the fixed size bound', () => {
    const path = join(folder(), 'fixtures-report.json');
    writeFileSync(path, '{'); expect(readEvaluationReport(path, () => hash).status).toBe('unavailable');
    writeFileSync(path, ' '.repeat(131073)); expect(readEvaluationReport(path, () => hash)).toMatchObject({ reason: 'report_invalid' });
  });
  it('rejects stale extraction code rather than presenting old numbers as current', () => {
    const path = join(folder(), 'fixtures-report.json'); writeFileSync(path, JSON.stringify(report()));
    expect(readEvaluationReport(path, () => 'b'.repeat(64))).toEqual({ status: 'unavailable', reason: 'report_stale' });
    expect(readEvaluationReport(path, () => { throw new Error('Missing compiled reader'); })).toMatchObject({ reason: 'report_stale' });
  });
  it('rejects inconsistent denominators and fabricated accuracy', () => {
    const wrong = report(); wrong.comparison[1]!.fieldAccuracy.total = 100;
    expect(evaluationReportSchema.safeParse(wrong).success).toBe(false);
    const inflated = report(); inflated.comparison[2]!.fieldAccuracy.accuracy = 1;
    expect(evaluationReportSchema.safeParse(inflated).success).toBe(false);
    const duplicated = report(); duplicated.comparison[1]!.mode = 'generic';
    expect(evaluationReportSchema.safeParse(duplicated).success).toBe(false);
  });
  it('rejects unmeasured zero-AI statements and any raw extra source body', () => {
    for (const change of [{ networkAttempts: 1 }, { guardInstalled: false }, { scope: 'all_production_traffic' }, { bytes: 123 }]) {
      const value = report(); Object.assign(value.aiTransfer, change);
      expect(evaluationReportSchema.safeParse(value).success).toBe(false);
    }
    expect(evaluationReportSchema.safeParse({ ...report(), emailBody: 'Must not be published' }).success).toBe(false);
  });
  it('does not call repeated training data a successful fresh-value demo', () => {
    const value = report(); value.correctionDemo.nextExpected = value.correctionDemo.corrected;
    value.correctionDemo.nextAfter = value.correctionDemo.corrected;
    expect(evaluationReportSchema.safeParse(value).success).toBe(false);
  });
  it('fingerprints the actual compiled rules and changes when a reader changes', () => {
    const root = folder();
    for (const file of EVALUATION_RUNTIME_FILES) { const path = join(root, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, file); }
    const before = evaluationRuntimeFingerprint(root);
    const reader = join(root, EVALUATION_RUNTIME_FILES[0]); writeFileSync(reader, readFileSync(reader, 'utf8') + 'changed');
    expect(evaluationRuntimeFingerprint(root)).not.toBe(before);
  });
  it('uses the same fingerprint for Windows and Unix line endings', () => {
    const root = folder();
    for (const file of EVALUATION_RUNTIME_FILES) { const path = join(root, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'one\ntwo\n'); }
    const before = evaluationRuntimeFingerprint(root);
    for (const file of EVALUATION_RUNTIME_FILES) writeFileSync(join(root, file), 'one\r\ntwo\r\n');
    expect(evaluationRuntimeFingerprint(root)).toBe(before);
  });
});
