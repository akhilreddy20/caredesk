#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureRoot = resolve(projectRoot, 'fixtures');
const apiRequire = createRequire(resolve(projectRoot, 'apps/api/package.json'));
apiRequire('reflect-metadata');
const { ConfigService } = apiRequire('@nestjs/config');
let ExtractionService;
try { ({ ExtractionService } = apiRequire('./dist/extraction/extraction.service.js')); }
catch {
  console.error('Build the shared package and API first: pnpm --filter @caredesk/shared build && pnpm --filter @caredesk/api build');
  process.exit(2);
}

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--mock' && !arg.startsWith('--report='));
if (unknown.length) {
  console.error('Usage: pnpm eval:extraction [--report=path.json]');
  process.exit(2);
}
if (args.includes('--mock')) console.log('--mock is a compatibility alias: this run still uses the actual local rules parser, never scripted replies.');

const manifest = JSON.parse(await readFile(resolve(fixtureRoot, 'manifest.json'), 'utf8'));
if (!manifest.synthetic) throw new Error('Only synthetic fixtures may be printed by this evaluator.');
const readFixture = (path, encoding) => {
  const fullPath = resolve(fixtureRoot, path);
  const rel = relative(fixtureRoot, fullPath);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Fixture path must remain inside /fixtures.');
  return readFile(fullPath, encoding);
};
const service = new ExtractionService(new ConfigService({ EXTRACT_MAX_INPUT_CHARS: 40000 }));
const measuredFields = [
  'doc_type', 'person_name', 'provider', 'reference_last4', 'amount',
  'issue_date', 'expiry_date', 'due_date', 'covered_persons', 'vehicle_reg',
];
console.log(`LOCAL RULES EXTRACTION — no model or external API calls\nSynthetic fixture date: ${manifest.evaluationDate}`);
console.log('Metric: exact JSON equality on 10 structured factual fields per fixture. Summary, rule-completeness score, and evidence are diagnostics; every record must pass the schema.');
console.log('Text fixtures use their checked-in text sidecars; PDF/DOCX/email readers are tested separately in the end-to-end pipeline.');
const results = [];
let correct = 0;
let total = 0;
for (const fixture of manifest.cases) {
  const expected = JSON.parse(await readFixture(fixture.expectedPath, 'utf8'));
  const input = { kind: fixture.kind, title: fixture.title, sourceType: fixture.sourceType, mimeType: fixture.mimeType };
  if (fixture.kind === 'text') input.text = await readFixture(fixture.textPath || fixture.contentPath, 'utf8');
  // Media bytes are deliberately not read: there is no OCR or image interpretation.
  total += measuredFields.length;
  console.log(`\n[${fixture.id}]`);
  try {
    const result = await service.extract(input);
    const failedFields = [];
    for (const field of Object.keys(expected)) {
      const scored = measuredFields.includes(field);
      const equal = isDeepStrictEqual(expected[field], result.data[field]);
      if (scored && equal) correct += 1;
      if (scored && !equal) failedFields.push(field);
      console.log(`  ${field}: ${scored ? (equal ? 'PASS' : 'FAIL') : 'diagnostic'}\n    expected: ${JSON.stringify(expected[field])}\n    actual:   ${JSON.stringify(result.data[field])}`);
    }
    console.log(`  review reasons: ${result.reviewReasons.join(', ') || 'none'}`);
    results.push({ id: fixture.id, expected, actual: result.data, attempts: result.attempts, reviewReasons: result.reviewReasons, failedFields });
  } catch {
    const reason = 'local_extraction_or_schema_validation_failed';
    console.log(`  FAILED: ${reason}`);
    results.push({ id: fixture.id, expected, error: reason, failedFields: measuredFields });
  }
}
const accuracy = total ? correct / total : 0;
const failures = results.filter((result) => result.failedFields.length);
const report = {
  mode: 'deterministic_rules', modelAccuracyMeasured: false, synthetic: true,
  evaluationDate: manifest.evaluationDate, measuredFields, correct, total, accuracy,
  failureCount: failures.length, results,
  limits: ['A small synthetic fixture set does not measure accuracy across arbitrary real documents.',
    'Source-script person names are preserved. Exact-string scoring may differ from a Romanized reference name even when family assignment succeeds.',
    'Scans and images intentionally return no inferred facts and require manual entry.'],
};
console.log(`\nLocal structured-field exact-match accuracy: ${correct}/${total} (${(accuracy * 100).toFixed(2)}%)`);
console.log('No LLM, embedding model, OCR, API credentials, or provider calls were used. Confidence values are rule-completeness scores, not calibrated probabilities.');
console.log(`Failures: ${failures.length}${failures.length ? '\n' + failures.map((failure) => `  ${failure.id}: ${failure.error || failure.failedFields.join(', ')}`).join('\n') : ' (none)'}`);
const reportArg = args.find((arg) => arg.startsWith('--report='));
if (reportArg) await writeFile(resolve(process.cwd(), reportArg.slice('--report='.length)), JSON.stringify(report, null, 2) + '\n');
process.exitCode = failures.length ? 1 : 0;
