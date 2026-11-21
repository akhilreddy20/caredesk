#!/usr/bin/env node
import 'dotenv/config';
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
let JsonLlmService;
let InvalidLlmOutputError;
try {
  ({ ExtractionService } = apiRequire('./dist/extraction/extraction.service.js'));
  ({ JsonLlmService, InvalidLlmOutputError } = apiRequire('./dist/extraction/json-llm.service.js'));
} catch {
  console.error('Build the shared package and API first: pnpm --filter @caredesk/shared build && pnpm --filter @caredesk/api build');
  process.exit(2);
}

const args = process.argv.slice(2);
const mock = args.includes('--mock');
const unknown = args.filter((arg) => arg !== '--mock' && !arg.startsWith('--report='));
if (unknown.length) {
  console.error('Usage: pnpm eval:extraction [--mock] [--report=path.json]');
  process.exit(2);
}
if (!mock && !process.env.ANTHROPIC_API_KEY) {
  console.error('LIVE extraction was not run: ANTHROPIC_API_KEY is missing. Live accuracy is not measured.');
  console.error('Use --mock only for the explicitly scripted contract check; it does not measure model accuracy.');
  process.exit(2);
}

const manifest = JSON.parse(await readFile(resolve(fixtureRoot, 'manifest.json'), 'utf8'));
if (!manifest.synthetic) throw new Error('Only synthetic fixtures may be printed by this evaluator.');
const readFixture = (path, encoding) => {
  const fullPath = resolve(fixtureRoot, path);
  const rel = relative(fixtureRoot, fullPath);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Fixture path must remain inside /fixtures.');
  return readFile(fullPath, encoding);
};
const config = new ConfigService({
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
  LLM_MAX_INPUT_CHARS: Number(process.env.LLM_MAX_INPUT_CHARS || 40000),
  LLM_TIMEOUT_MS: Number(process.env.LLM_TIMEOUT_MS || 60000),
  GOOGLE_DOWNLOAD_MAX_BYTES: Number(process.env.GOOGLE_DOWNLOAD_MAX_BYTES || 20971520),
});
const measuredFields = [
  'doc_type', 'person_name', 'provider', 'reference_last4', 'amount',
  'issue_date', 'expiry_date', 'due_date', 'covered_persons', 'vehicle_reg',
];
const mode = mock ? 'SCRIPTED CONTRACT CHECK — not live model accuracy' : 'LIVE ANTHROPIC EXTRACTION';
console.log(`${mode}\nSynthetic fixture date: ${manifest.evaluationDate}`);
console.log('Metric: exact JSON equality on 10 structured factual fields per fixture; summary, confidence and evidence are displayed as diagnostics and must pass schema validation.');
const results = [];
let correct = 0;
let total = 0;
for (const fixture of manifest.cases) {
  const expected = JSON.parse(await readFixture(fixture.expectedPath, 'utf8'));
  const scripted = mock ? JSON.parse(await readFixture(fixture.mockResponsePath, 'utf8')) : null;
  const llm = mock ? {
    async generate(request) {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        request.onAttempt?.(attempt);
        const raw = scripted.responses[Math.min(attempt - 1, scripted.responses.length - 1)];
        try {
          const validated = request.schema.safeParse(JSON.parse(raw));
          if (validated.success) return validated.data;
        } catch { /* Scripted malformed responses deliberately exercise the retry path. */ }
      }
      throw new InvalidLlmOutputError();
    },
  } : new JsonLlmService(config);
  const service = new ExtractionService(llm, config);
  const input = { kind: fixture.kind, title: fixture.title, sourceType: fixture.sourceType, mimeType: fixture.mimeType };
  if (fixture.kind === 'text') input.text = await readFixture(fixture.textPath || fixture.contentPath, 'utf8');
  else input.data = await readFixture(fixture.contentPath);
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
    console.log(`  attempts: ${result.attempts}; review reasons: ${result.reviewReasons.join(', ') || 'none'}`);
    results.push({ id: fixture.id, expected, actual: result.data, attempts: result.attempts, reviewReasons: result.reviewReasons, failedFields });
  } catch (error) {
    // Never print provider errors, request content, credentials, or raw error objects.
    const reason = error instanceof InvalidLlmOutputError ? 'invalid_structured_output_after_two_attempts' : 'extraction_unavailable';
    console.log(`  FAILED: ${reason}`);
    results.push({ id: fixture.id, expected, error: reason, failedFields: measuredFields });
  }
}
const accuracy = total ? correct / total : 0;
const failures = results.filter((result) => result.failedFields.length);
const report = { mode: mock ? 'mock_contract' : 'live', modelAccuracyMeasured: !mock, synthetic: true, evaluationDate: manifest.evaluationDate, measuredFields, correct, total, accuracy, failureCount: failures.length, results };
console.log(`\n${mock ? 'Scripted contract' : 'Live structured-field'} accuracy: ${correct}/${total} (${(accuracy * 100).toFixed(2)}%)`);
if (mock) console.log('Live model accuracy: NOT MEASURED. Scripted replies test validation, redaction, retry, review rules, and evaluator wiring only.');
console.log(`Failures: ${failures.length}${failures.length ? '\n' + failures.map((failure) => `  ${failure.id}: ${failure.error || failure.failedFields.join(', ')}`).join('\n') : ' (none)'}`);
const reportArg = args.find((arg) => arg.startsWith('--report='));
if (reportArg) await writeFile(resolve(process.cwd(), reportArg.slice('--report='.length)), JSON.stringify(report, null, 2) + '\n');
process.exitCode = failures.length ? 1 : 0;
