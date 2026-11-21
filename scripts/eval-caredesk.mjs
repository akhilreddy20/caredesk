#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
import dotenv from 'dotenv';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureRoot = resolve(root, 'fixtures');
// Read optional local endpoint/OCR settings only. No external API key is ever used.
dotenv.config({ path: resolve(root, '.env') });
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
apiRequire('reflect-metadata');
const { ConfigService } = apiRequire('@nestjs/config');
const { ExtractionService } = apiRequire('./dist/extraction/extraction.service.js');
const { RulesExtractor } = apiRequire('./dist/extraction/rules.extractor.js');
const { LocalModelExtractor } = apiRequire('./dist/extraction/local-model.extractor.js');
const { LocalModelClient } = apiRequire('./dist/extraction/local-model.client.js');
const { HybridExtractor } = apiRequire('./dist/extraction/hybrid.extractor.js');
const { PrivacyService } = apiRequire('./dist/privacy/privacy.service.js');
const { RedactorService } = apiRequire('./dist/privacy/redactor.service.js');
const { ExternalAiGateway } = apiRequire('./dist/privacy/external-ai.gateway.js');
const { readDriveContent } = apiRequire('./dist/ingestion/content-reader.js');
const { AssignmentService } = apiRequire('./dist/family/assignment.service.js');
const { fieldReviewReasons } = apiRequire('./dist/ingestion/record-store.service.js');
const { triageDocument } = apiRequire('./dist/triage/triage.rules.js');
const { buildLinks } = apiRequire('./dist/linking/linking.rules.js');
const { generateActions } = apiRequire('./dist/actions/action-rules.js');

const arguments_ = process.argv.slice(2);
const unknown = arguments_.filter((arg) => !arg.startsWith('--mode=') && !arg.startsWith('--report=') && arg !== '--strict');
const modeArgument = arguments_.find((arg) => arg.startsWith('--mode='))?.slice(7) ?? 'all';
if (unknown.length || !['all', 'rules', 'local', 'hybrid'].includes(modeArgument)) {
  console.error('Usage: pnpm eval:caredesk [--mode=all|rules|local|hybrid] [--report=path.json] [--strict]');
  process.exit(2);
}
const modes = modeArgument === 'all' ? ['rules', 'local', 'hybrid'] : [modeArgument];
const readFixture = (path, encoding) => {
  const full = resolve(fixtureRoot, path);
  const rel = relative(fixtureRoot, full);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Fixture paths must stay inside /fixtures.');
  return readFile(full, encoding);
};
const manifest = JSON.parse(await readFixture('manifest.json', 'utf8'));
const truth = JSON.parse(await readFixture('caredesk-issues.json', 'utf8'));
if (!manifest.synthetic || !truth.synthetic) throw new Error('Only synthetic fixtures can be printed by this evaluator.');
const userId = 'synthetic-eval-user';
const members = manifest.family.map((member) => ({ ...member, userId, id: `member-${member.relation}`, createdAt: '2026-11-21T00:00:00Z' }));
const fieldNames = ['doc_type', 'person_name', 'provider', 'reference_last4', 'amount', 'issue_date', 'expiry_date', 'due_date', 'covered_persons', 'vehicle_reg'];
const numericSetting = (name, fallback, minimum, maximum) => {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`Invalid ${name}; use a bounded integer.`);
  return value;
};
const settings = {
  EXTRACT_MAX_INPUT_CHARS: numericSetting('EXTRACT_MAX_INPUT_CHARS', 40000, 1500, 100000),
  OCR_ENABLED: process.env.OCR_ENABLED !== 'false', TESSERACT_PATH: process.env.TESSERACT_PATH || 'tesseract',
  OCR_TIMEOUT_MS: numericSetting('OCR_TIMEOUT_MS', 30000, 1000, 60000),
  OCR_MAX_PAGES: numericSetting('OCR_MAX_PAGES', 10, 1, 30),
  LOCAL_MODEL_URL: process.env.LOCAL_MODEL_URL || 'http://127.0.0.1:11434',
  LOCAL_MODEL_NAME: process.env.LOCAL_MODEL_NAME || 'qwen2.5:3b',
  LOCAL_MODEL_TIMEOUT_MS: numericSetting('LOCAL_MODEL_TIMEOUT_MS', 60000, 1000, 120000),
  LOCAL_ONLY_MODE: true,
};
const assignment = new AssignmentService(new ConfigService(settings));
const expectedIssues = new Set(truth.expectedIssues);
const reports = [];

function issueSignature(action) {
  if (['expiring', 'overdue', 'payment_due'].includes(action.kind)) return `${action.kind}:${action.evidenceItemIds[0]}`;
  if (action.kind === 'mismatch') return `mismatch:${action.dedupeKey.split(':')[2]}:${[...action.evidenceItemIds].sort().join('+')}`;
  const type = action.dedupeKey.split(':')[2];
  return `missing:${type}:${type === 'health_insurance' ? action.memberId?.replace('member-', '') : action.facts.en.vehicle}`;
}

console.log('CareDesk local-first comparison — synthetic sources only');
console.log(`Fixed evaluation date: ${manifest.evaluationDate}; no manual corrections are injected.`);
console.log('External requests are disabled in this evaluator, even if API keys exist in .env. Hybrid measures its default consent-blocked rules path.');
console.log('Local mode reports unavailable when an actual cloud-disabled local model is not running; fallback rules are not scored as model accuracy.');
console.log('Accuracy = exact equality on 10 factual fields per source. Issues = matched independent fixture issue signatures. False alarms = unexpected signatures.');

for (const mode of modes) {
  const config = new ConfigService({ ...settings, EXTRACTION_MODE: mode });
  const rules = new RulesExtractor(config);
  const local = new LocalModelExtractor(rules, new LocalModelClient(config));
  // Exercise the real HybridExtractor. These fixtures deliberately have no user
  // permission/context; the DB guard cannot mint or consume a real approval.
  const unavailableDatabase = {
    query: async () => { throw new Error('No database approvals exist in the evaluator.'); },
    withTransaction: async () => { throw new Error('No database approvals exist in the evaluator.'); },
  };
  const privacy = new PrivacyService(unavailableDatabase, config);
  const redactor = new RedactorService();
  const hybrid = new HybridExtractor(config, rules, privacy, redactor, new ExternalAiGateway(config, privacy, redactor));
  const service = new ExtractionService(config, rules, local, hybrid);
  const rows = [];
  const documents = [];
  let correct = 0;
  for (const fixture of manifest.cases) {
    const start = performance.now();
    try {
      const expected = JSON.parse(await readFixture(fixture.expectedPath, 'utf8'));
      let input;
      let readerReasons = [];
      if (fixture.sourceType === 'drive') {
        const read = await readDriveContent(await readFixture(fixture.contentPath), fixture.mimeType, fixture.title);
        input = read.input; readerReasons = read.reviewReasons;
      } else {
        input = { kind: 'text', title: fixture.title, sourceType: 'gmail', mimeType: fixture.mimeType,
          sender: 'synthetic@example.test', text: await readFixture(fixture.textPath, 'utf8') };
      }
      input.knownNames = members.flatMap((member) => [member.name, ...member.aliases]);
      const result = await service.extract(input);
      const triage = triageDocument({ ...input, text: result.sourceText ?? input.text }, truth.senderAllowlist);
      const assigned = assignment.assign(result.data.person_name, result.data.covered_persons, members);
      const reasons = [...new Set([...result.reviewReasons, ...readerReasons, ...fieldReviewReasons(result.data), ...assigned.reviewReasons, ...triage.reviewReasons])];
      const failedFields = fieldNames.filter((field) => !isDeepStrictEqual(expected[field], result.data[field]));
      correct += fieldNames.length - failedFields.length;
      const status = reasons.length ? 'needs_review' : 'done';
      documents.push({ itemId: fixture.id, userId, memberId: assigned.memberId, sourceType: fixture.sourceType,
        fields: result.data, coveredMemberIds: assigned.coveredMemberIds, status });
      rows.push({ id: fixture.id, expected, actual: result.data, failedFields, reviewReasons: reasons, status,
        assignedMemberId: assigned.memberId, modeUsed: result.modeUsed ?? 'rules', ocrUsed: result.ocrUsed ?? false,
        unavailableReason: result.unavailableReason ?? null, externalAttempted: result.externalAttempted ?? false,
        elapsedMs: Number((performance.now() - start).toFixed(3)) });
    } catch {
      rows.push({ id: fixture.id, error: 'reader_or_extractor_failed', failedFields: fieldNames,
        elapsedMs: Number((performance.now() - start).toFixed(3)) });
    }
  }
  const links = buildLinks(documents, members);
  const actions = generateActions({ userId, members, documents, links, today: manifest.evaluationDate,
    deferGaps: rows.some((row) => row.status !== 'done') });
  const observed = new Set(actions.map(issueSignature));
  const caught = [...observed].filter((issue) => expectedIssues.has(issue));
  const falseAlarms = [...observed].filter((issue) => !expectedIssues.has(issue));
  const genuineLocal = rows.filter((row) => row.modeUsed === 'local').length;
  const unavailable = mode === 'local' && genuineLocal === 0;
  const total = manifest.cases.length * fieldNames.length;
  const attemptedMsPerDocument = rows.reduce((sum, row) => sum + row.elapsedMs, 0) / manifest.cases.length;
  const report = {
    mode, status: unavailable ? 'local_model_unavailable' : mode === 'hybrid' ? 'external_blocked_by_design' : 'measured',
    correct: unavailable ? null : correct, total, accuracy: unavailable ? null : correct / total,
    issuesCaught: unavailable ? null : caught.length, expectedIssueCount: expectedIssues.size,
    falseAlarms: unavailable ? null : falseAlarms.length,
    msPerDocument: unavailable ? null : Number(attemptedMsPerDocument.toFixed(3)),
    attemptedMsPerDocument: Number(attemptedMsPerDocument.toFixed(3)),
    completedAutomatically: rows.filter((row) => row.status === 'done').length,
    genuineLocalOutputs: genuineLocal, externalAttempts: rows.filter((row) => row.externalAttempted).length,
    caughtIssueIds: caught, unexpectedIssueIds: falseAlarms,
    deferredOrMissedIssueIds: [...expectedIssues].filter((issue) => !observed.has(issue)),
    failures: rows.filter((row) => row.error || row.failedFields.length || row.unavailableReason), rows,
  };
  reports.push(report);
  console.log(`\n${mode}: ${report.status}; ${report.completedAutomatically}/${manifest.cases.length} automatically complete.`);
  for (const row of rows) if (row.failedFields.length || row.reviewReasons?.length || row.unavailableReason) {
    console.log(`  ${row.id}: mismatches=${row.failedFields.join(',') || 'none'}; review=${row.reviewReasons?.join(',') || 'none'}${row.unavailableReason ? `; ${row.unavailableReason}` : ''}`);
  }
}

console.log('\nComparison (actual runs; no scripted model responses):');
console.table(reports.map((report) => ({
  Mode: report.mode,
  Accuracy: report.accuracy === null ? 'not measured' : `${report.correct}/${report.total} (${(report.accuracy * 100).toFixed(1)}%)`,
  'Issues caught': report.issuesCaught === null ? 'not measured' : `${report.issuesCaught}/${report.expectedIssueCount}`,
  'False alarms': report.falseAlarms ?? 'not measured',
  'ms/document': report.msPerDocument ?? 'not measured',
  Status: report.status,
})));
console.log('Review deferrals count as not-yet-caught issues, not as false alarms. The separate E2E test checks the final feed after explicit human reviews.');
console.log('A tiny synthetic benchmark is not an accuracy or latency guarantee for real paperwork. OCR language/model availability and hardware affect results.');
const reportPath = arguments_.find((arg) => arg.startsWith('--report='))?.slice(9);
if (reportPath) await writeFile(resolve(process.cwd(), reportPath), JSON.stringify({ synthetic: true, evaluationDate: manifest.evaluationDate,
  externalRequestsAllowed: false, automatedOnly: true, measuredFields: fieldNames, expectedIssues: [...expectedIssues], reports }, null, 2) + '\n');
const pipelineFailure = reports.some((report) => report.rows.some((row) => row.error));
const strictFailure = arguments_.includes('--strict') && reports.some((report) => report.status === 'local_model_unavailable'
  || report.correct !== report.total || (report.issuesCaught ?? 0) !== report.expectedIssueCount || (report.falseAlarms ?? 0) > 0);
process.exitCode = pipelineFailure || strictFailure ? 1 : 0;
