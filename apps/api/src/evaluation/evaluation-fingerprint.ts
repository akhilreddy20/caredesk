import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The report is tied to the compiled local readers, rules, assignment and training corpus. */
export const EVALUATION_RUNTIME_FILES = [
  'apps/api/dist/extraction/local-rules.extractor.js',
  'apps/api/dist/extraction/extraction-output.js',
  'apps/api/dist/extraction/text-parser.js',
  'apps/api/dist/extraction/provider-profiles.js',
  'apps/api/dist/extraction/classifier.js',
  'apps/api/dist/extraction/source-redaction.js',
  'apps/api/dist/extraction/local-ocr.service.js',
  'apps/api/dist/extraction/ocr.js',
  'apps/api/dist/extraction/ocr.worker.js',
  'apps/api/dist/extraction/image-preprocess.js',
  'apps/api/dist/ingestion/content-reader.js',
  'apps/api/dist/triage/triage.rules.js',
  'apps/api/dist/family/assignment.service.js',
  'apps/api/dist/corrections/rule-engine.js',
  'packages/shared/dist/india.js',
  'packages/shared/dist/phase2.js',
  'packages/shared/dist/corrections.js',
  'fixtures/classifier-training.json',
] as const;

export function evaluationRuntimeFingerprint(root = resolve(__dirname, '../../../..')): string {
  const hash = createHash('sha256');
  for (const name of EVALUATION_RUNTIME_FILES) {
    hash.update(name); hash.update('\0'); hash.update(readFileSync(resolve(root, name), 'utf8').replace(/\r\n?/gu, '\n')); hash.update('\0');
  }
  return hash.digest('hex');
}
