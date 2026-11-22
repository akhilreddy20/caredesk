import { Injectable } from '@nestjs/common';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluationReportSchema, type EvaluationReportResponse } from '@caredesk/shared';
import { evaluationRuntimeFingerprint } from './evaluation-fingerprint';

const MAX_REPORT_BYTES = 131072;

/** Fixed local, synthetic aggregate report. No live documents or request-triggered evaluation. */
export function readEvaluationReport(path: string, fingerprint = evaluationRuntimeFingerprint): EvaluationReportResponse {
  let json: unknown;
  try {
    const file = statSync(path);
    if (!file.isFile() || file.size > MAX_REPORT_BYTES) return { status: 'unavailable', reason: 'report_invalid' };
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { status: 'unavailable', reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'report_missing' : 'report_invalid' };
  }
  const result = evaluationReportSchema.safeParse(json);
  if (!result.success) return { status: 'unavailable', reason: 'report_invalid' };
  try {
    if (result.data.runtimeFingerprint !== fingerprint()) return { status: 'unavailable', reason: 'report_stale' };
  } catch { return { status: 'unavailable', reason: 'report_stale' }; }
  return { status: 'available', report: result.data };
}

@Injectable()
export class EvaluationService {
  getReport(): EvaluationReportResponse {
    return readEvaluationReport(resolve(__dirname, 'fixtures-report.json'));
  }
}
