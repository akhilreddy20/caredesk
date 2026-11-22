#!/usr/bin/env node
import { readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureRoot = resolve(root, 'fixtures');
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
const args = process.argv.slice(2);
if (args.some((arg) => !arg.startsWith('--report=') && arg !== '--strict' && arg !== '--mock' && arg !== '--publish')
  || args.filter((arg) => arg.startsWith('--report=')).length > 1 || args.includes('--report=')) {
  console.error('Usage: pnpm eval:extraction [--report=path.json] [--strict] [--publish]');
  process.exit(2);
}
// Only explicit local reader settings are used; never read a credentials-bearing .env file.
let installNetworkGuard;
try { ({ installNetworkGuard } = apiRequire('./dist/common/network-guard.js')); }
catch {
  console.error('Build the shared package and API first; pnpm eval:extraction performs those builds automatically.');
  process.exit(2);
}
const restoreGuard = installNetworkGuard();
const transports = { fetch: globalThis.fetch, httpRequest: http.request, httpsRequest: https.request, connect: net.Socket.prototype.connect };
const observedNetworkCalls = { fetch: 0, http: 0, https: 0, socket: 0 };
// Observe the actual guarded transports. Nothing in the fixture run needs a request.
globalThis.fetch = function (...arguments_) { observedNetworkCalls.fetch++; return Reflect.apply(transports.fetch, globalThis, arguments_); };
http.request = function (...arguments_) { observedNetworkCalls.http++; return Reflect.apply(transports.httpRequest, http, arguments_); };
https.request = function (...arguments_) { observedNetworkCalls.https++; return Reflect.apply(transports.httpsRequest, https, arguments_); };
net.Socket.prototype.connect = function (...arguments_) { observedNetworkCalls.socket++; return Reflect.apply(transports.connect, this, arguments_); };
syncBuiltinESMExports();

const fixtureHashes = new Map();
const readFixture = async (path, encoding) => {
  const full = resolve(fixtureRoot, path);
  const rel = relative(fixtureRoot, full);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('fixture_path_outside_root');
  const bytes = await readFile(full);
  const canonical = /\.(?:json|txt|eml)$/u.test(path) ? Buffer.from(bytes.toString('utf8').replace(/\r\n?/gu, '\n')) : bytes;
  fixtureHashes.set(path, createHash('sha256').update(canonical).digest('hex'));
  return encoding ? bytes.toString(encoding) : bytes;
};
async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + '\n'); await rename(temporary, path); }
  finally { await unlink(temporary).catch(() => undefined); }
}
const numericSetting = (name, fallback, minimum, maximum) => {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error('invalid_numeric_configuration');
  return value;
};
const fields = ['doc_type', 'person_name', 'provider', 'reference_last4', 'amount', 'issue_date', 'expiry_date', 'due_date', 'covered_persons', 'vehicle_reg'];
const expectedRelations = Object.freeze({
  'health-dad': 'father', 'renewal-dad': 'father', 'receipt-dad': 'father',
  'rc-mom': 'mother', 'lab-mom-hi': 'mother', 'motor-self-overdue': 'self', 'renewal-self-unpaid': 'self', 'blurry-warranty': null,
});
// Explicit synthetic benchmark configuration, not a production trust-list change.
const senderAllowlist = ['starhealth.example', 'seva-labs.example', 'hdfcergo.example', 'suraksha.example', 'fixtures.example'];
const ratio = (correct, total) => ({ correct, total, accuracy: total ? correct / total : null });
const percent = (value) => value === null ? 'not measured' : `${(value * 100).toFixed(2)}%`;
const scoreLabel = (score) => `${score.correct}/${score.total} (${percent(score.accuracy)})`;

try {
  apiRequire('reflect-metadata');
  const { ConfigService } = apiRequire('@nestjs/config');
  const { LocalRulesExtractor } = apiRequire('./dist/extraction/local-rules.extractor.js');
  const { readDriveContent, textLocations } = apiRequire('./dist/ingestion/content-reader.js');
  const { collectMimeParts, decodeMimeHeader, decodeTextPart, htmlToPlainText } = apiRequire('./dist/gmail/mime.js');
  const { AssignmentService } = apiRequire('./dist/family/assignment.service.js');
  const { fieldReviewReasons } = apiRequire('./dist/ingestion/record-store.service.js');
  const { triageDocument } = apiRequire('./dist/triage/triage.rules.js');
  const { learnRuleFromCorrection } = apiRequire('./dist/corrections/rule-engine.js');
  const { evaluationRuntimeFingerprint } = apiRequire('./dist/evaluation/evaluation-fingerprint.js');
  const { evaluationReportSchema } = apiRequire('@caredesk/shared');
  const manifest = JSON.parse(await readFixture('manifest.json', 'utf8'));
  const scanManifest = JSON.parse(await readFixture('local-only/manifest.json', 'utf8'));
  const learning = JSON.parse(await readFixture('local-only/correction-learning.json', 'utf8'));
  const profilesManifest = JSON.parse(await readFixture('local-only/provider-comparison.json', 'utf8'));
  if (![manifest, scanManifest, learning, profilesManifest].every((entry) => entry.synthetic === true)) throw new Error('synthetic_fixtures_required');
  if (learning.corrections.length !== 5 || !learning.heldOut.length) throw new Error('five_corrections_and_holdout_required');
  const teachingIds = new Set(learning.corrections.map((entry) => entry.id));
  const inlineLearningIds = new Set([...learning.corrections, ...learning.heldOut].map((entry) => entry.id));
  if (learning.heldOut.some((entry) => teachingIds.has(entry.id) || learning.corrections.some((sample) => sample.text === entry.text))) throw new Error('correction_holdout_overlap');
  const members = manifest.family.map((member) => ({ ...member, userId: 'synthetic-evaluation', id: `member-${member.relation}`, createdAt: `${manifest.evaluationDate}T00:00:00Z` }));
  const settings = {
    EXTRACT_MAX_INPUT_CHARS: numericSetting('EXTRACT_MAX_INPUT_CHARS', 40000, 1500, 100000),
    OCR_ENABLED: process.env.OCR_ENABLED !== 'false', TESSERACT_PATH: process.env.TESSERACT_PATH || 'tesseract',
    OCR_TIMEOUT_MS: numericSetting('OCR_TIMEOUT_MS', 30000, 1000, 60000), OCR_MAX_PAGES: numericSetting('OCR_MAX_PAGES', 10, 1, 30),
    CLASSIFICATION_CONFIDENCE_THRESHOLD: Number(process.env.CLASSIFICATION_CONFIDENCE_THRESHOLD || 0.7),
    PERSON_MATCH_THRESHOLD: Number(process.env.PERSON_MATCH_THRESHOLD || 0.82), PERSON_MATCH_MARGIN: Number(process.env.PERSON_MATCH_MARGIN || 0.06),
  };
  for (const name of ['CLASSIFICATION_CONFIDENCE_THRESHOLD', 'PERSON_MATCH_THRESHOLD', 'PERSON_MATCH_MARGIN']) {
    if (!Number.isFinite(settings[name]) || settings[name] < 0 || settings[name] > 1) throw new Error('invalid_confidence_configuration');
  }
  const config = new ConfigService(settings);
  const extractor = new LocalRulesExtractor(config);
  const assignment = new AssignmentService(config);

  // These checked-in EML fixtures are single-part messages. Decode them through
  // the same production MIME/header/plain-text helpers used by Gmail ingestion.
  // This adapter does not pretend to implement a general RFC822 MIME parser.
  async function emailInput(fixture) {
    const raw = (await readFixture(fixture.contentPath, 'utf8')).replace(/\r\n?/g, '\n');
    const boundary = raw.indexOf('\n\n');
    if (boundary < 0) throw new Error('fixture_email_headers_missing');
    const headers = raw.slice(0, boundary).replace(/\n[\t ]+/g, ' ').split('\n').map((line) => {
      const colon = line.indexOf(':');
      if (colon < 1) throw new Error('fixture_email_header_invalid');
      return { name: line.slice(0, colon), value: line.slice(colon + 1).trim() };
    });
    const header = (name) => decodeMimeHeader(headers.find((entry) => entry.name.toLowerCase() === name)?.value ?? '');
    const mimeType = (header('content-type').split(';')[0] || 'text/plain').toLowerCase();
    if (!['text/plain', 'text/html'].includes(mimeType)) throw new Error('fixture_email_requires_single_part');
    const encoding = header('content-transfer-encoding').toLowerCase();
    if (encoding && !['8bit', '7bit', 'binary', 'base64'].includes(encoding)) throw new Error('fixture_email_encoding_unsupported');
    const bytes = Buffer.from(raw.slice(boundary + 2), encoding === 'base64' ? 'base64' : 'utf8');
    const { textParts } = collectMimeParts({ mimeType, headers, body: { data: bytes.toString('base64url'), size: bytes.length } });
    const body = textParts.map((part) => {
      const decoded = decodeTextPart(part.data ?? '', part.charset);
      return part.mimeType === 'text/html' ? htmlToPlainText(decoded) : decoded;
    }).join('\n\n');
    const sender = header('from'), subject = header('subject') || fixture.title, date = header('date') || 'not stated';
    const text = `Subject: ${subject}\nFrom: ${sender}\nDate: ${date}\n\n${body}`;
    return { kind: 'text', text, sender, title: subject, sourceType: 'gmail', mimeType: 'message/rfc822', locations: textLocations(text) };
  }

  const preparedCache = new Map();
  async function prepareFixture(fixture) {
    if (preparedCache.has(fixture.id)) return preparedCache.get(fixture.id);
    const start = performance.now();
    let input; let readerReasons = [];
    if (Object.hasOwn(fixture, 'text')) {
      // Inline fixtures model already-decoded synthetic messages, not unsupported
      // text-file uploads. Their body text and expected fields stay untouched.
      // Metadata is fixed by fixture group before any extraction/scoring occurs.
      const learningMessage = inlineLearningIds.has(fixture.id);
      input = { kind: 'text', text: fixture.text,
        title: fixture.title || (learningMessage ? 'Synthetic health insurance policy' : 'Synthetic document'),
        sourceType: fixture.sourceType || 'gmail', mimeType: fixture.mimeType || 'message/rfc822',
        sender: fixture.sender || (learningMessage ? 'notice@suraksha.example' : 'documents@fixtures.example'),
        locations: textLocations(fixture.text) };
    } else if (fixture.sourceType === 'gmail') input = await emailInput(fixture);
    else {
      const read = await readDriveContent(await readFixture(fixture.contentPath), fixture.mimeType, fixture.title);
      input = read.input; readerReasons = read.reviewReasons;
    }
    input.knownNames = members.flatMap((member) => [member.name, ...member.aliases]);
    const prepared = await extractor.prepare(input);
    // Only the synthetic prepared text is reused in process, never original image/PDF buffers.
    const { data: originalBytes, ...metadata } = input;
    if (originalBytes) originalBytes.fill(0);
    const result = { input: metadata, prepared, readerReasons, preparationMs: performance.now() - start };
    preparedCache.set(fixture.id, result);
    return result;
  }

  async function runCase(fixture, learnedRules = [], providerProfiles = true) {
    const start = performance.now();
    const expected = fixture.expected ?? JSON.parse(await readFixture(fixture.expectedPath, 'utf8'));
    if (fields.some((field) => !Object.hasOwn(expected, field))) throw new Error('fixture_expected_fields_missing');
    const relation = Object.hasOwn(fixture, 'expectedMemberRelation') ? fixture.expectedMemberRelation : expectedRelations[fixture.id];
    if (relation === undefined || (relation !== null && !members.some((member) => member.relation === relation))) throw new Error('fixture_assignment_truth_missing');
    const expectedMemberId = relation === null ? null : `member-${relation}`;
    try {
      const ready = await prepareFixture(fixture);
      const { prepared, readerReasons } = ready;
      const input = { ...ready.input, learnedRules, providerProfiles };
      const extractionStarted = performance.now();
      const result = extractor.fromPrepared(structuredClone(prepared), input);
      const assigned = assignment.assign(result.data.person_name, result.data.covered_persons, members);
      const triage = triageDocument({ sourceType: input.sourceType, title: input.title, filename: input.title, sender: input.sender, mimeType: input.mimeType }, senderAllowlist);
      const reviewReasons = [...new Set([...readerReasons, ...result.reviewReasons, ...fieldReviewReasons(result.data), ...assigned.reviewReasons, ...triage.reviewReasons])];
      const differences = fields.filter((field) => !isDeepStrictEqual(expected[field], result.data[field])).map((field) => ({ field, expected: expected[field], actual: result.data[field] }));
      return { id: fixture.id, expected, actual: result.data, expectedMemberId, actualMemberId: assigned.memberId,
        assignmentCorrect: assigned.memberId === expectedMemberId, assignmentScore: assigned.score,
        differences, reviewReasons, status: reviewReasons.length ? 'needs_review' : 'done',
        readerKind: input.kind, ocrEligible: input.kind !== 'text', ocrUsed: result.ocrUsed === true,
        requiredReadableOcr: fixture.requiredReadableOcr === true, ocrConfidence: result.data.processing?.ocrConfidence ?? null,
        elapsedMs: Number((ready.preparationMs + performance.now() - extractionStarted).toFixed(3)) };
    } catch {
      return { id: fixture.id, expected, expectedMemberId, actualMemberId: null, assignmentCorrect: false,
        error: 'local_reader_extractor_or_schema_failed', differences: fields.map((field) => ({ field, expected: expected[field], actual: null })),
        reviewReasons: ['pipeline_failed'], status: 'failed', elapsedMs: Number((performance.now() - start).toFixed(3)) };
    }
  }
  function summarize(rows) {
    const perField = Object.fromEntries(fields.map((field) => [field, ratio(rows.filter((row) => !row.error && isDeepStrictEqual(row.expected[field], row.actual[field])).length, rows.length)]));
    const total = rows.length * fields.length;
    const correct = Object.values(perField).reduce((sum, score) => sum + score.correct, 0);
    const named = rows.filter((row) => row.expectedMemberId !== null);
    const needsReview = rows.filter((row) => row.status === 'needs_review').length;
    return { documentCount: rows.length, overall: ratio(correct, total), perField,
      docType: perField.doc_type, personAssignment: ratio(rows.filter((row) => row.assignmentCorrect).length, rows.length),
      namedPersonAssignment: ratio(named.filter((row) => row.assignmentCorrect).length, named.length),
      needsReview: { count: needsReview, total: rows.length, rate: rows.length ? needsReview / rows.length : null },
      failedDocuments: rows.filter((row) => row.error).length,
      msPerDocument: rows.length ? Number((rows.reduce((sum, row) => sum + row.elapsedMs, 0) / rows.length).toFixed(3)) : null,
      rows };
  }
  function printSummary(label, summary) {
    console.log(`\n${label}: ${summary.documentCount} documents`);
    console.table(Object.entries(summary.perField).map(([field, score]) => ({ Field: field, Correct: `${score.correct}/${score.total}`, Accuracy: percent(score.accuracy) })));
    console.log(`Overall: ${scoreLabel(summary.overall)}; document type: ${scoreLabel(summary.docType)}; person assignment: ${scoreLabel(summary.personAssignment)}`);
    console.log(`Named-person assignment (excludes expected abstentions): ${scoreLabel(summary.namedPersonAssignment)}`);
    console.log(`Needs review: ${summary.needsReview.count}/${summary.needsReview.total} (${percent(summary.needsReview.rate)}); failed: ${summary.failedDocuments}; mean ${summary.msPerDocument} ms/document`);
    for (const row of summary.rows) {
      console.log(`  ${row.id}: ${row.status}; ${row.elapsedMs} ms; OCR=${row.ocrUsed ? 'used' : row.ocrEligible ? 'no readable output' : 'not needed'}; review=${row.reviewReasons.join(',') || 'none'}`);
      for (const difference of row.differences) console.log(`    ${difference.field}: expected ${JSON.stringify(difference.expected)}; actual ${JSON.stringify(difference.actual)}`);
      if (!row.assignmentCorrect) console.log(`    assignment: expected ${row.expectedMemberId}; actual ${row.actualMemberId}`);
      if (row.error) console.log(`    error: ${row.error}`);
    }
  }

  console.log(`CAREDESK LOCAL-ONLY EXTRACTION\nFixed synthetic fixture date: ${manifest.evaluationDate}`);
  if (args.includes('--mock')) console.log('--mock is retained for command compatibility; the real local readers/extractor still run.');
  console.log('Actual PDF/DOCX readers, production MIME helpers, native bilingual OCR, local classifier and person assignment; no scripted extraction outputs.');
  console.log('The production network guard is installed. Google is allow-listed by policy, but no fixture needs a network request. OCR workers install the same guard.');
  console.log(`Review rates include extraction, assignment and triage; controlled synthetic sender allow-list: ${senderAllowlist.join(', ')}.`);
  console.log('Inline correction fixtures model decoded RFC822 messages from notice@suraksha.example with a health-policy subject; inline profile fixtures use their declared subjects and documents@fixtures.example. Their text/expected values are unchanged.');
  const rows = [];
  for (const fixture of [...manifest.cases, ...scanManifest.cases.map((entry) => ({ ...entry, requiredReadableOcr: true }))]) rows.push(await runCase(fixture));
  const main = summarize(rows);
  printSummary('Main fixture evaluation', main);
  const ocrRows = rows.filter((row) => row.ocrEligible || row.requiredReadableOcr);
  const unavailableReasons = [...new Set(ocrRows.flatMap((row) => row.reviewReasons).filter((reason) => /^ocr_(?:disabled|unavailable|worker_unavailable|languages_unavailable|failed|timeout)$/u.test(reason)))];
  const ocr = { fixtureCount: ocrRows.length, readableFixturesRequired: ocrRows.filter((row) => row.requiredReadableOcr).length,
    fixturesWithReadableOutput: ocrRows.filter((row) => row.ocrUsed).length,
    requiredReadableSucceeded: ocrRows.filter((row) => row.requiredReadableOcr).every((row) => row.ocrUsed),
    unavailableReasons, status: unavailableReasons.length ? 'unavailable_or_failed' : 'executed', languages: ['eng', 'hin'] };
  console.log(`OCR availability: ${ocr.status}; readable output ${ocr.fixturesWithReadableOutput}/${ocr.fixtureCount}; ${unavailableReasons.join(', ') || 'no unavailable-tool/language reason reported'}`);

  const beforeRows = [];
  for (const fixture of learning.heldOut) beforeRows.push(await runCase(fixture));
  const ruleMap = new Map(); const corrections = [];
  for (const example of learning.corrections) {
    const hint = { field: example.correction.field, label: example.correction.label };
    const draft = learnRuleFromCorrection({ text: example.text, provider: example.provider, hint,
      correctedValue: example.correction.value, locations: textLocations(example.text) });
    if (!draft) throw new Error('correction_source_validation_failed');
    const key = JSON.stringify([draft.scopeType, draft.scopeKey, draft.field, draft.label.toLowerCase()]);
    const existing = ruleMap.get(key);
    const rule = existing ? { ...existing, supportCount: existing.supportCount + 1 }
      : { ...draft, id: `synthetic-correction-rule-${ruleMap.size + 1}`, userId: 'synthetic-evaluation', supportCount: 1 };
    ruleMap.set(key, rule);
    corrections.push({ fixtureId: example.id, field: hint.field, label: hint.label, validatedAgainstSource: true, ruleId: rule.id, supportCount: rule.supportCount });
  }
  const rules = [...ruleMap.values()];
  // Literal corrected values were used only to corroborate their own source.
  // The learned rule contains labels/positions/scope, never those values.
  if (rules.some((rule) => Object.hasOwn(rule, 'value') || Object.hasOwn(rule, 'correctedValue'))) throw new Error('literal_value_in_learned_rule');
  const afterRows = [];
  for (const fixture of learning.heldOut) afterRows.push(await runCase(fixture, rules));
  const before = summarize(beforeRows), after = summarize(afterRows);
  const improvement = after.overall.accuracy > before.overall.accuracy;
  const correctionComparison = { provider: learning.provider, correctionCount: corrections.length, corrections, learnedRules: rules,
    heldOutDocumentCount: learning.heldOut.length, literalValuesStoredInRules: false, improved: improvement,
    fieldAccuracyGain: after.overall.accuracy - before.overall.accuracy, before, after };
  console.log(`\nCORRECTION LEARNING: ${corrections.length} source-backed corrections; ${rules.length} learned rule(s); ${learning.heldOut.length} different held-out documents.`);
  console.table(rules.map((rule) => ({ Rule: rule.id, ProviderOrSender: rule.scopeKey, Field: rule.field, Label: rule.label, SupportingCorrections: rule.supportCount })));
  console.table([{ Phase: 'Before corrections', ...before }, { Phase: 'After five corrections', ...after }].map((entry) => ({
    Phase: entry.Phase, Fields: scoreLabel(entry.overall), 'Doc type': scoreLabel(entry.docType), 'Person assignment': scoreLabel(entry.personAssignment),
    'Needs review': `${entry.needsReview.count}/${entry.needsReview.total} (${percent(entry.needsReview.rate)})`, 'ms/document': entry.msPerDocument,
  })));
  printSummary('Held-out documents before corrections', before);
  printSummary('Held-out documents after corrections', after);
  console.log(`Observed held-out improvement: ${improvement ? 'yes' : 'NO'}; ${(correctionComparison.fieldAccuracyGain * 100).toFixed(2)} percentage points.`);

  // Every comparison stage sees the same held-out documents and identical acquired/OCR text.
  const comparisonFixtures = [...manifest.cases,
    ...scanManifest.cases.map((entry) => ({ ...entry, requiredReadableOcr: true })),
    ...profilesManifest.cases, ...learning.heldOut];
  if (new Set(comparisonFixtures.map((fixture) => fixture.id)).size !== comparisonFixtures.length
    || comparisonFixtures.some((fixture) => teachingIds.has(fixture.id)
      || (fixture.text && learning.corrections.some((teaching) => teaching.text === fixture.text)))) {
    throw new Error('comparison_teaching_overlap');
  }
  const compared = [];
  for (const stage of [
    { mode: 'generic', label: 'Generic rules', providerProfiles: false, rules: [] },
    { mode: 'profiles', label: 'With provider profiles', providerProfiles: true, rules: [] },
    { mode: 'corrected', label: 'After five user corrections', providerProfiles: true, rules },
  ]) {
    const stageRows = [];
    for (const fixture of comparisonFixtures) stageRows.push(await runCase(fixture, stage.rules, stage.providerProfiles));
    compared.push({ mode: stage.mode, label: stage.label, ...summarize(stageRows) });
  }
  const comparison = { fixtureIds: comparisonFixtures.map((fixture) => fixture.id),
    groups: { main: manifest.cases.length, scans: scanManifest.cases.length,
      providerProfiles: profilesManifest.cases.length, correctionHoldout: learning.heldOut.length },
    teachingFixtureIds: [...teachingIds], sharedPreparedText: true, stages: compared };
  console.log(`\nSAME-FIXTURE COMPARISON: ${comparisonFixtures.length} documents, ${comparisonFixtures.length * fields.length} exact fields in every stage; five teaching documents excluded.`);
  console.table(compared.map((entry) => ({ Stage: entry.label, Fields: scoreLabel(entry.overall),
    'Doc type': scoreLabel(entry.docType), 'Person assignment': scoreLabel(entry.personAssignment),
    'Needs review': `${entry.needsReview.count}/${entry.needsReview.total} (${percent(entry.needsReview.rate)})`,
    Failed: entry.failedDocuments, 'ms/document': entry.msPerDocument })));

  // A separate, one-correction demo uses the same production rule learner. The
  // next source carries a different literal date; neither source enters training metrics.
  const demoSender = 'notice@suraksha.example';
  const teaching = learning.corrections[0];
  const next = learning.heldOut[0];
  const asDemo = (fixture, id) => ({ ...fixture, id, title: 'Synthetic health insurance policy',
    sender: demoSender, sourceType: 'gmail', mimeType: 'message/rfc822' });
  const demoTeaching = asDemo(teaching, 'demo-teaching-one');
  const demoNext = asDemo(next, 'demo-next-document');
  const demoBefore = await runCase(demoTeaching);
  const demoNextBefore = await runCase(demoNext);
  const learnedDemo = learnRuleFromCorrection({ text: teaching.text, provider: teaching.provider, sender: demoSender,
    hint: { field: teaching.correction.field, label: teaching.correction.label },
    correctedValue: teaching.correction.value, locations: textLocations(teaching.text) });
  if (!learnedDemo || Object.hasOwn(learnedDemo, 'value') || Object.hasOwn(learnedDemo, 'correctedValue')) throw new Error('demo_correction_not_source_backed');
  const demoRule = { ...learnedDemo, id: 'synthetic-single-correction', userId: 'synthetic-evaluation', supportCount: 1 };
  const demoNextAfter = await runCase(demoNext, [demoRule]);
  const correctionDemo = { field: teaching.correction.field, sender: demoSender, provider: teaching.provider,
    scope: demoRule.scopeType, before: demoBefore.actual?.expiry_date ?? null, corrected: teaching.correction.value,
    nextBefore: demoNextBefore.actual?.expiry_date ?? null, nextAfter: demoNextAfter.actual?.expiry_date ?? null,
    nextExpected: next.expected.expiry_date,
    success: !demoBefore.error && !demoNextBefore.error && !demoNextAfter.error
      && demoBefore.actual?.expiry_date !== teaching.correction.value
      && demoNextBefore.actual?.expiry_date !== next.expected.expiry_date
      && demoNextAfter.actual?.expiry_date === next.expected.expiry_date
      && next.expected.expiry_date !== teaching.correction.value,
    learnedLiteralValue: false };
  console.log('\nDEMO: THE CORRECTION MOMENT');
  console.log(`1. ${demoSender}: expiry was ${correctionDemo.before ?? 'unknown'}; user confirms ${correctionDemo.corrected} beside "${teaching.correction.label}".`);
  console.log(`2. Learn the ${correctionDemo.scope}-scoped label. The corrected date is not stored in the rule.`);
  console.log(`3. Next document from ${demoSender}: ${correctionDemo.nextBefore ?? 'unknown'} -> ${correctionDemo.nextAfter ?? 'unknown'}; expected ${correctionDemo.nextExpected}; success=${correctionDemo.success}.`);

  const networkAttempted = Object.values(observedNetworkCalls).some((count) => count !== 0);
  const pipelineFailure = [main, before, after, ...compared].some((summary) => summary.failedDocuments > 0) || networkAttempted || !improvement || !correctionDemo.success;
  const strictFailures = [
    ...(main.overall.correct !== main.overall.total ? ['field_mismatches'] : []),
    ...(main.personAssignment.correct !== main.personAssignment.total ? ['person_assignment_mismatches'] : []),
    ...(unavailableReasons.length || !ocr.requiredReadableSucceeded ? ['required_ocr_unavailable_or_unreadable'] : []),
    ...(after.overall.correct !== after.overall.total ? ['held_out_correction_mismatches'] : []),
  ];
  const report = { mode: 'local_rules_only', synthetic: true, evaluationDate: manifest.evaluationDate, measuredFields: fields,
    network: { productionGuardInstalled: true, policy: 'Required Google endpoints only; evaluator opens no storage connections', observedParentTransportCalls: observedNetworkCalls,
      ocrWorkerGuardInstalled: true },
    benchmarkConfiguration: { classificationThreshold: settings.CLASSIFICATION_CONFIDENCE_THRESHOLD, senderAllowlist, ocrEnabled: settings.OCR_ENABLED,
      inlineMessageAdapter: { mimeType: 'message/rfc822', correctionSender: 'notice@suraksha.example',
        correctionSubject: 'Synthetic health insurance policy', profileSender: 'documents@fixtures.example',
        profilesUseDeclaredSubjects: true, originalMainAndScanMetadataUnchanged: true, sourceTextUnchanged: true } },
    main, baselineEight: summarize(rows.slice(0, manifest.cases.length)), scans: summarize(rows.slice(manifest.cases.length)), ocr, correctionComparison, comparison, correctionDemo,
    pipelineFailure, strictFailures,
    limitations: [
      'Ten exact factual fields per document are scored; summaries, confidence, processing metadata and evidence are diagnostics.',
      'These small synthetic samples do not establish real-world accuracy or a calibrated confidence probability.',
      'Source-script person names can differ from a Romanized expected string while family assignment is correct.',
      'Historical policy expiry is deliberately withheld from a current-expiry field even when an older reference fixture expects it.',
      'The five corrections teach one provider-scoped label; correction teaching documents are excluded from all comparison stages.',
      'The three headline stages score the same original ten fixtures, two extra provider-label fixtures and four held-out correction fixtures.',
      'The same locally prepared OCR text is reused across stages; reported timings add that shared acquisition duration to each stage extraction.',
      'Provider-anchor fixtures are deliberately synthetic coverage tests, not independent evidence of population-wide improvements.',
      'Inline correction cases model decoded RFC822 messages from notice@suraksha.example with a health-policy subject. Profile cases use their declared subjects and documents@fixtures.example; both sender domains are benchmark-only allow-list entries. Bodies and expected values are unchanged.',
      'The local classifier is trained separately from the main, scan and correction-learning evaluation documents.',
      'Synthetic single-part EML is adapted through production MIME/header/text helpers; this is not a live Gmail fetch.',
      'Transport observations cover the parent process; the separate OCR worker installs the guard and uses the local Tesseract executable.',
    ] };
  const reportPath = args.find((arg) => arg.startsWith('--report='))?.slice('--report='.length);
  const fixtureSetHash = createHash('sha256').update(JSON.stringify([...fixtureHashes.entries()].sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
  const networkAttempts = Object.values(observedNetworkCalls).reduce((sum, count) => sum + count, 0);
  const publicReportCandidate = { schemaVersion: 1, synthetic: true, generatedAt: new Date().toISOString(),
    fixtureDate: manifest.evaluationDate, fixtureSetHash, runtimeFingerprint: evaluationRuntimeFingerprint(root),
    documentCount: comparisonFixtures.length, fieldCount: fields.length, groups: comparison.groups,
    benchmarkConfiguration: { classificationThreshold: settings.CLASSIFICATION_CONFIDENCE_THRESHOLD,
      personMatchThreshold: settings.PERSON_MATCH_THRESHOLD, personMatchMargin: settings.PERSON_MATCH_MARGIN,
      ocrEnabled: settings.OCR_ENABLED, ocrLanguages: ['eng', 'hin'], ocrMaxPages: settings.OCR_MAX_PAGES,
      maxInputChars: settings.EXTRACT_MAX_INPUT_CHARS },
    comparison: compared.map((stage) => ({ mode: stage.mode, label: stage.label, fieldAccuracy: stage.overall,
      docTypeAccuracy: stage.docType, personAssignmentAccuracy: stage.personAssignment,
      needsReview: stage.needsReview, failedDocuments: stage.failedDocuments, msPerDocument: stage.msPerDocument })),
    corrections: { teachingCount: corrections.length, heldOutCount: learning.heldOut.length,
      provider: learning.provider, trainingExcluded: true },
    aiTransfer: { bytes: 0, scope: 'this_fixture_run', networkAttempts, guardInstalled: true },
    correctionDemo, limitations: report.limitations };
  const publicValidation = evaluationReportSchema.safeParse(publicReportCandidate);
  const publishable = publicValidation.success && !pipelineFailure && ocr.requiredReadableSucceeded && !unavailableReasons.length;
  report.fixtureSetHash = fixtureSetHash;
  report.publication = { requested: args.includes('--publish'), eligible: publishable, published: false };
  if (args.includes('--publish')) {
    if (!publishable) {
      console.error('Evaluation report not published: a complete guarded run with required OCR is needed.');
    } else {
      await writeJsonAtomic(resolve(root, 'apps/api/src/evaluation/fixtures-report.json'), publicValidation.data);
      await writeJsonAtomic(resolve(root, 'apps/api/dist/evaluation/fixtures-report.json'), publicValidation.data);
      report.publication.published = true;
      console.log('Published the synthetic aggregate report for the Eval page. No original source text is in that report.');
    }
  }
  if (reportPath) await writeJsonAtomic(resolve(process.cwd(), reportPath), report);
  console.log(`\nGuarded parent transport calls: ${JSON.stringify(observedNetworkCalls)}`);
  if (!networkAttempted) console.log('Data that left the server: 0 bytes to AI services (this guarded fixture run only).');
  console.log(`Strict-mode findings: ${strictFailures.join(', ') || 'none'}; pipeline failure: ${pipelineFailure}.`);
  process.exitCode = pipelineFailure || (args.includes('--strict') && strictFailures.length) || (args.includes('--publish') && !publishable) ? 1 : 0;
} catch (error) {
  // Failures can contain source/provider diagnostics; print only our bounded codes.
  const code = error instanceof Error && /^[a-z_]{1,100}$/u.test(error.message) ? error.message : 'evaluation_setup_or_pipeline_failed';
  console.error(`Evaluation failed: ${code}`);
  process.exitCode = 1;
} finally {
  globalThis.fetch = transports.fetch; http.request = transports.httpRequest; https.request = transports.httpsRequest;
  net.Socket.prototype.connect = transports.connect; restoreGuard();
}
