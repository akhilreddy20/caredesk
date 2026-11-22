import { z } from 'zod';

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const boundedText = z.string().min(1).max(600);
export const evaluationScoreSchema = z.object({
  correct: z.number().int().min(0), total: z.number().int().min(1), accuracy: z.number().min(0).max(1),
}).strict().superRefine((score, context) => {
  if (score.correct > score.total || Math.abs(score.accuracy - score.correct / score.total) > 1e-9) {
    context.addIssue({ code: 'custom', message: 'The accuracy must match its numerator and denominator.' });
  }
});
const resultSchema = z.object({
  mode: z.enum(['generic', 'profiles', 'corrected']), label: z.string().min(1).max(80),
  fieldAccuracy: evaluationScoreSchema, docTypeAccuracy: evaluationScoreSchema,
  personAssignmentAccuracy: evaluationScoreSchema,
  needsReview: z.object({ count: z.number().int().min(0), total: z.number().int().min(1), rate: z.number().min(0).max(1) }).strict(),
  failedDocuments: z.number().int().min(0), msPerDocument: z.number().nonnegative(),
}).strict();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
export const evaluationReportSchema = z.object({
  schemaVersion: z.literal(1), synthetic: z.literal(true), generatedAt: z.iso.datetime(), fixtureDate: isoDate,
  fixtureSetHash: hash, runtimeFingerprint: hash, documentCount: z.number().int().min(1).max(1000),
  fieldCount: z.number().int().min(1).max(50),
  groups: z.object({ main: z.number().int().min(0), scans: z.number().int().min(0),
    providerProfiles: z.number().int().min(0), correctionHoldout: z.number().int().min(0) }).strict(),
  benchmarkConfiguration: z.object({ classificationThreshold: z.number().min(0).max(1), personMatchThreshold: z.number().min(0).max(1),
    personMatchMargin: z.number().min(0).max(1), ocrEnabled: z.boolean(), ocrLanguages: z.tuple([z.literal('eng'), z.literal('hin')]),
    ocrMaxPages: z.number().int().min(1).max(30), maxInputChars: z.number().int().min(1500).max(100000) }).strict(),
  comparison: z.array(resultSchema).length(3),
  corrections: z.object({ teachingCount: z.literal(5), heldOutCount: z.number().int().min(1),
    provider: z.string().min(1).max(160), trainingExcluded: z.literal(true) }).strict(),
  aiTransfer: z.object({ bytes: z.literal(0), scope: z.literal('this_fixture_run'), networkAttempts: z.literal(0),
    guardInstalled: z.literal(true) }).strict(),
  correctionDemo: z.object({ field: z.literal('expiry_date'), sender: z.string().email().max(254), provider: z.string().min(1).max(160),
    scope: z.enum(['provider', 'sender']), before: isoDate.nullable(), corrected: isoDate,
    nextBefore: isoDate.nullable(), nextAfter: isoDate.nullable(), nextExpected: isoDate, success: z.boolean(),
    learnedLiteralValue: z.literal(false) }).strict(),
  limitations: z.array(boundedText).min(1).max(20),
}).strict().superRefine((report, context) => {
  if (report.comparison.map((entry) => entry.mode).join(',') !== 'generic,profiles,corrected') {
    context.addIssue({ code: 'custom', path: ['comparison'], message: 'Every mode must appear once in comparison order.' });
  }
  if (Object.values(report.groups).reduce((sum, count) => sum + count, 0) !== report.documentCount
    || report.groups.correctionHoldout !== report.corrections.heldOutCount) {
    context.addIssue({ code: 'custom', path: ['groups'], message: 'Fixture groups must share the stated denominator.' });
  }
  for (const [index, result] of report.comparison.entries()) {
    if (result.fieldAccuracy.total !== report.documentCount * report.fieldCount
      || result.docTypeAccuracy.total !== report.documentCount || result.personAssignmentAccuracy.total !== report.documentCount
      || result.needsReview.total !== report.documentCount || result.needsReview.count > report.documentCount
      || result.failedDocuments > report.documentCount
      || Math.abs(result.needsReview.rate - result.needsReview.count / result.needsReview.total) > 1e-9) {
      context.addIssue({ code: 'custom', path: ['comparison', index], message: 'All modes must score the same fixture set.' });
    }
  }
  if (report.correctionDemo.success && (report.correctionDemo.nextAfter !== report.correctionDemo.nextExpected
    || report.correctionDemo.nextBefore === report.correctionDemo.nextExpected
    || report.correctionDemo.corrected === report.correctionDemo.nextExpected)) {
    context.addIssue({ code: 'custom', path: ['correctionDemo'], message: 'The demo must learn a label and read a fresh, different value.' });
  }
});
export type EvaluationReport = z.infer<typeof evaluationReportSchema>;
export type EvaluationReportResponse = { status: 'available'; report: EvaluationReport }
  | { status: 'unavailable'; reason: 'report_missing' | 'report_invalid' | 'report_stale' };
