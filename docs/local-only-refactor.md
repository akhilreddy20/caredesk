# CareDesk strict local-only refactor

> Historical release report. The current Supabase update keeps this model-free extraction engine and permits the explicitly configured hosted database with verified TLS. Its former loopback-only storage restriction below is superseded. Use the [Supabase deployment guide](supabase-deployment.md) and [upgrade guide](supabase-upgrade.md) for current hosting instructions; the measurements below remain records of this earlier release.

This report supersedes the prior optional-model privacy release. It describes the single local rules pipeline, correction learning, network/dependency boundary and evaluation method. Earlier reports are retained as historical records.

## Inspected baseline and changes

The starting release had rules/local-model/hybrid extractors, a consented external gateway, OCR without the requested image preprocessing, local templates with optional external polish, deterministic linking/actions and keyword search. Ingestion already held original bytes transiently, used version-bound jobs and persisted bounded source snippets.

The current release removes all language-model implementations, model clients, external provider dispatch and polishing. It preserves the `Extractor` interface with exactly one implementation, `LocalRulesExtractor`. `ExtractionService` is a facade over that implementation. Original structured document/API contracts remain where possible; evidence coordinates and processing diagnostics are additive fields, and corrections gain optional learning metadata.

Provider profiles are versioned **configuration**, not a new provider database. Migration `0005_local_correction_rules.sql` adds the local rule/audit tables, revokes historical external permissions and quarantines unverified legacy extraction provenance. The additive `0006_mask_vehicle_identifiers.sql` migration masks historical full registrations in retained records. Existing users, source IDs, family assignments and handled decisions are preserved. Old extraction results cannot keep driving the active feed while awaiting fresh local processing.

## Local text acquisition

| Source | Local path | Retained material |
| --- | --- | --- |
| Text PDF | `pdf-parse` | Structured facts, masked evidence/short chunks, page/line metadata |
| Scan/image or scanned PDF page | In-memory render/preprocessing → native Tesseract `eng+hin` | Facts/evidence, OCR confidence and positions; no original bytes |
| DOCX | `mammoth` raw-text reader | Facts/evidence and text lines; physical page unavailable |
| Gmail | Existing message fetch and HTML-to-text handling | Sender, subject, date and masked excerpt capped at 1,500 characters |

The image pipeline composites onto white, converts to grayscale, scales within pixel limits, estimates small rotation through a bounded projection-profile search, deskews and thresholds. Tesseract receives bytes through stdin and returns TSV through stdout. Page/line confidence is included where available. Low OCR confidence cannot be raised by a stronger keyword match.

Workers limit input/output bytes, source dimensions, pixels, page count, text count and elapsed time. Original files and OCR temporary files are not written by the ingestion pipeline. Missing OCR tools/data, malformed images, timeouts, partial scans and truncation lead to explicit review reasons. Installing language data is an operator setup action; the application never fetches it to repair a failed OCR job.

## Layered document classification

1. **Provider/sender hints:** starter configuration maps exact domains and explicitly identified providers to candidate document families.
2. **Weighted keywords:** English/Hindi terms and document headings contribute category scores. A renewal notice or premium receipt can mention its underlying insurance product without becoming that policy. Contradictory document headings require review.
3. **Local statistical tie-breaker:** a small TF-IDF/multinomial-logistic classifier trains deterministically from `fixtures/classifier-training.json`. Its corpus is separate from evaluation and correction-learning documents. No SDK, server or generated text is involved.

A sender alone does not establish category or authenticity. Weak/unseparated scores become `other`, with review required. The default classification threshold is 0.7; it may be raised through validated configuration. The classifier is a small starter model trained on synthetic examples, not a production-accuracy claim.

Starter profiles cover Star Health, HDFC ERGO, LIC, SBI, BESCOM and Parivahan/transport documents. They define label synonyms, field anchors and bounded adjacent-line layout hints. The extractor tries those anchors before generic parsing. Contradictory generic/profile facts are not silently overwritten.

## Fields, positions and review

Indian dates support DD/MM/YYYY, ordinal/day/month English forms and Hindi month names/digits. Labels establish issue, cover-start, expiry and payment-due roles; nearby candidates and agreement determine selection. Historical, illustrative and conflicting dates are not promoted to current facts.

Amounts support ₹, Rs., INR, Indian commas and lakh/crore, with payable/premium context distinguished from unrelated amounts. References and licence/account/policy identifiers are recognized by patterns and stored as last-four suffixes. Vehicle registration is also stored as last four: `vehicle_reg` exposes the suffix, while an optional server-owned `vehicle_match_key` contains a user-scoped, 64-hex-character HMAC fingerprint. The full normalized registration is used only in transient local extraction before persistence. Linking and RC coverage use the fingerprint and never infer vehicle equality from a shared suffix. Names are matched to family members through aliases, normalization, Hindi transliteration and fuzzy-score separation; an uncertain match remains unassigned.

The matching key is internal metadata: document responses omit it, and correction requests cannot supply it. Migration `0006_mask_vehicle_identifiers.sql` clears untrustworthy historical keys and queues affected in-scope vehicle records for reprocessing. A last-four-only historical record cannot establish a matching identity until the source is read again or a full registration is supplied for a local correction.

Evidence includes a masked source quote, one-based line, and page where available. Page is null for text without physical-page information. Coordinates identify retained evidence for review; they do not imply that CareDesk stores a complete rendered original. OCR evidence carries confidence as well.

The combined confidence incorporates classification, label-match strength, candidate agreement and OCR quality. It is a heuristic score, not a calibrated probability. Scores below 0.7, missing expiry on expiring document types, unreadable input, ambiguous people and conflicting candidates require review. Linking/actions admit only eligible current, sufficiently trusted records. Coverage gaps are deferred while connected inventory is incomplete or records remain uncertain.

## Correction learning

The existing correction endpoint accepts optional `learn: [{field,label,page?,line?}]`. The user supplies the corrected field alongside its literal source label. The service checks retained original source chunks/evidence and requires a unique parsed value matching that correction. It can also learn automatically when original labelled evidence already verifies the corrected value.

A reusable rule stores:

- User ownership and exact normalized provider or sender-domain scope.
- The target field and a bounded literal label.
- Corroborated page/line hints, if available.
- A support count and timestamps.

It does **not** store a replacement value or executable regex/code. Each later document is parsed anew. Full identifier candidates are compared in memory before last-four truncation, so two references sharing a suffix do not silently agree. Conflicting current candidates or disagreement with generic/profile anchors require review. Historical policy sections are excluded.

Learning commits through the same locked, version-checked transaction as the user's correction. Repeated edits of one document/source revision count as one observation; separate documents can reinforce a template. Audit events cover creation, reinforcement, application and deletion. Tenant foreign keys and server ownership checks prevent another account from reading, applying or deleting a rule.

Deleting a rule removes its reusable template and preserves its lifecycle audit. A stale in-flight rule application cannot commit after the rule is deleted. Account deletion cascades both rules and audit. Position hints are corroboration: a value is not blindly copied from the same line on a different document.

Routes:

| Route | Result |
| --- | --- |
| `GET /api/correction-rules` | Owned reusable rule metadata |
| `GET /api/correction-rules/audit` | Recent lifecycle/application metadata |
| `DELETE /api/correction-rules/:id` | Delete an owned template |
| `PATCH /api/documents/:id/fields` | Existing correction contract plus optional `learn` hints |

## Linking, actions, drafts and search

The existing provider/reference/product/person linking rules and deterministic action engine remain. They use local extracted facts and reviewed corrections. Expiry, overdue, payment, missing coverage and mismatch actions use fixed English/Hindi wording. No language model decides a link or writes an alert.

Renewal email, checklist and parent-message drafts are local templates with explicit unknown slots. External polishing is unavailable. Search uses literal full-text/keyword excerpts and source links. No embedding service, semantic model or generated answer is used. This refactor adds no message sending or write access to Google.

## Fixed local-only policy and network boundary

`EXTRACTION_MODE=rules` and `LOCAL_ONLY_MODE=true` are the only accepted mode settings. Database and Redis hosts must be loopback. The browser calls same-origin `/api`; its development proxy must target loopback. There is no environment switch or account opt-in that can restore an LLM path.

The application installs the network guard before bootstrapping. It covers supported `fetch`, HTTP/HTTPS and socket paths. HTTP requests are restricted to exact Google OAuth/Drive/Gmail hosts and required paths/methods; the socket boundary allows approved Google host/port combinations and configured local storage ports. Unapproved destinations, local language-model endpoints and redirects are rejected. The OCR worker installs its own guard before processing.

This is process-level defense, not an operating-system firewall or a sandbox for arbitrary replacement native executables. Native Tesseract is trusted installed software; unrelated programs on the host are outside CareDesk's policy. Dependency/Docker/OCR installation can require downloads before processing begins.

The source/dependency guard (`pnpm check:no-ai`) rejects prohibited SDK imports/dependencies and unapproved application network patterns. CI includes guard regression tests. Runtime checks and source checks complement each other; neither is presented as a proof against malicious arbitrary native code.

Historical consent/approval/audit tables remain to preserve schema and audit history. Account settings always report local-only; requests to enable external processing or create a new external approval fail. Former approval records cannot authorize a send. Historical audit reads do not perform network access.

## Storage and migration

Records remain in the configured local PostgreSQL database; jobs use local Redis. Stored material includes identity/encrypted refresh tokens, family data, source settings/IDs/links, masked metadata, structured fields, short evidence/chunks, corrections, learned labels/audit, links/actions and decisions. Email excerpts are capped at 1,500 characters. Vehicle fields, evidence, chunks and alert text retain only the last four registration characters; the separate matching fingerprint permits same-vehicle checks without retaining the full plate. Originals, full email bodies and generated draft bodies are not retained.

An old remote Supabase database is not copied or deleted automatically. Strict startup rejects that URL. Retaining its data requires a separate explicit export/restore with compatible PostgreSQL tooling, preserving the migration ledger and encryption key. That operator transfer necessarily contacts the old host and is distinct from document processing. See [the Windows guide](local-only-upgrade.md#3-prepare-local-storage).

The upgrade marks legacy extraction records without `processing.engine=local_rules` for fresh local processing. Their stored fields/manual overrides remain available for history and review, with historical vehicle identifiers masked by migration `0006_mask_vehicle_identifiers.sql`; current alerts are withheld until the rule pipeline establishes trusted records again. Previously handled action decisions remain. This prevents former model-derived records from silently satisfying the new local-only behavior.

## Evaluation method

```powershell
pnpm eval:extraction --report=extraction-evaluation.json
```

The evaluator runs actual text readers, native OCR when available, extraction, and person assignment. It reports:

| Metric | Meaning |
| --- | --- |
| Per-field accuracy | Exact expected-versus-actual values for the evaluated field |
| Document-type accuracy | Correct type across evaluated documents |
| Person-assignment accuracy | Correct family member/unassigned decision against explicit expected assignments |
| Review rate | Documents held for human review divided by evaluated documents |
| Timing | Actual elapsed work on the running host |
| Failures | Field differences, unavailable readers/OCR and review reasons |

Readable English/Hindi image fixtures exercise local OCR in addition to the existing PDF/DOCX/email examples. A failed/unavailable OCR run is reported, not substituted with a sidecar's expected text. Retaining an original-script name can affect strict text equality without affecting correct family assignment; the two metrics remain separate.

Field accuracy compares transient extractor candidates, including full synthetic vehicle registrations before the persistence boundary. Separate database and sync-to-actions tests verify that retained registration fields, evidence, chunks and alert text contain only the suffix and that vehicle matching uses server-created fingerprints.

The correction experiment uses five synthetic user corrections from one provider as training observations. It evaluates four **different** documents from that provider before and after applying the learned labels. Corrected literal values vary between documents, demonstrating that the rules locate new values instead of memorizing training answers. These records are separate from the classifier corpus and main accuracy fixtures.

This small synthetic benchmark demonstrates behavior and limitations. It does not estimate production accuracy for all Indian providers, handwriting, bad photographs or mixed-layout paperwork. Review is a deliberate safety outcome; do not hide review cases from the denominator or present human corrections as automated extraction accuracy.

## Verification results

The local evaluator completed on **21 November 2026** with native Tesseract and locally installed `eng`/`hin` language data. Measurements below come from `.artifacts/local-only-evaluation.json` and `.artifacts/local-only-evaluation.txt`. The command completed with exit code 0 in reporting mode; it still records the three exact-value differences below. `--strict` would fail on those differences.

### Extraction and OCR

The main set contains the original eight fixtures plus two separate readable PNGs, one English and one Hindi. Ten factual fields per document are scored, including expected null values. Summaries, confidence, evidence and processing metadata are diagnostics rather than part of the accuracy denominator.

| Metric | All 10 documents | Original 8 documents | 2 readable PNGs |
| --- | --- | --- | --- |
| Exact field accuracy | **97/100 (97%)** | 77/80 (96.25%) | 20/20 (100%) |
| Document-type accuracy | 9/10 (90%) | 7/8 (87.5%) | 2/2 (100%) |
| Person-assignment accuracy | 10/10 (100%) | 8/8 (100%) | 2/2 (100%) |
| Needs-review rate | **2/10 (20%)** | 2/8 (25%) | 0/2 (0%) |
| Failed documents | 0 | 0 | 0 |
| Mean elapsed time per document | 278.237 ms | 114.687 ms | 932.438 ms |

The assignment total includes one correctly unassigned document. Excluding that expected abstention, named-person assignment is **9/9**. Review rates include extraction, assignment and deterministic triage; this benchmark explicitly allows the synthetic sender domains `starhealth.example`, `seva-labs.example` and `hdfcergo.example`.

| Field | Correct / evaluated | Accuracy |
| --- | --- | --- |
| `doc_type` | 9/10 | 90% |
| `person_name` | 9/10 | 90% |
| `provider` | 10/10 | 100% |
| `reference_last4` | 10/10 | 100% |
| `amount` | 10/10 | 100% |
| `issue_date` | 10/10 | 100% |
| `expiry_date` | 9/10 | 90% |
| `due_date` | 10/10 | 100% |
| `covered_persons` | 10/10 | 100% |
| `vehicle_reg` | 10/10 | 100% |

All three OCR-eligible documents produced readable output, including the existing incomplete warranty image. Both required readable PNG cases passed. No missing executable, language or OCR-unavailable error occurred. The two PNG results demonstrate functioning English/Hindi OCR on clear synthetic images; they do not establish accuracy on arbitrary photographs or scans. Timing is a measurement of this host and run.

### Remaining exact-value differences

The reference expectations were retained unchanged:

| Fixture / field | Expected | Actual | Interpretation and review outcome |
| --- | --- | --- | --- |
| `lab-mom-hi.person_name` | `Savitri` | `सावित्री` | Extraction preserves the source script. Alias matching still assigns Mom correctly; no review is required for this document. |
| `renewal-self-unpaid.expiry_date` | `2026-11-01` | `null` | The source identifies a previous-policy expiry. The parser withholds it from the current expiry field and marks the document for review (`unparsed_expiry_date_context`, `low_confidence`). |
| `blurry-warranty.doc_type` | `other` | `warranty` | Native OCR reads the warranty heading. Missing person/expiry information keeps the document in review (`missing_person_name`, `missing_expiry_date`, `low_confidence`, `person_unassigned`). |

These three differences count against exact accuracy even when conservative withholding or source-script preservation is intentional. There were no pipeline failures; two records remain unsuitable for trusted automatic alerts until reviewed.

### Learning from five corrections

Five source-validated corrections for the synthetic provider **Suraksha Mutual** produced one rule: `synthetic-correction-rule-1`, scoped to `suraksha mutual`, mapping the label `Cover checkpoint` to `expiry_date`, with support count **5**. The rule records a line-6 hint and no corrected literal values. Four different documents from the same provider were then scored; the five teaching documents are excluded from these scores.

| Held-out metric | Before corrections | After five corrections |
| --- | --- | --- |
| Exact field accuracy | 36/40 (90%) | **40/40 (100%)** |
| Expiry-date accuracy | 0/4 (0%) | 4/4 (100%) |
| Document-type accuracy | 4/4 (100%) | 4/4 (100%) |
| Person-assignment accuracy | 4/4 (100%) | 4/4 (100%) |
| Needs-review rate | 4/4 (100%) | **0/4 (0%)** |
| Mean elapsed time per document | 1.975 ms | 1.850 ms |

The observed field-accuracy improvement is **10 percentage points**. Teaching dates and held-out dates differ, so applying the learned label must locate each document's new value. This experiment establishes one provider's label-learning behavior, not improvement across unseen provider layouts.

### Network observation and verification scope

The evaluator installed the production network guard before loading the pipeline. It observed **zero parent-process `fetch`, HTTP, HTTPS or socket calls**. The separate OCR worker installs the same guard and invokes the local Tesseract executable. Fixture processing needed no Google request and opened no database or Redis connection. This is application-level transport enforcement and observation, not an operating-system firewall test or a live Google-account integration test.

The local classifier's training corpus is separate from these evaluation documents. The samples remain small and synthetic; their scores are neither production-wide accuracy estimates nor evidence that the confidence score is a calibrated probability. The EML cases use production MIME/text helpers through a fixture adapter, not live Gmail retrieval. This evaluator does not measure action false alarms or live sync throughput.

### Integrated verification

| Check | Recorded result |
| --- | --- |
| `pnpm check:no-ai` | Passed: 122 runtime source files, workspace manifests, lockfile and 436 installed dependency directories inspected; no prohibited AI SDK detected. |
| Guard/migration regression runner | 4/4 tests passed, including rejection of SDK aliases, transitive dependencies, direct network calls and remote migration URLs. |
| Application regression suite | **544/544 tests passed across 40 test files**, including 20 runtime-network checks, local parsing, correction learning/deletion, tenant isolation, migration preservation, private vehicle identity checks and nine end-to-end cases. |
| `pnpm typecheck` | Passed for shared types, API and frontend. |
| `pnpm build` | Passed for shared types, API and frontend. Vite emitted non-blocking third-party annotation and bundle-size warnings. |
| `pnpm dev` startup smoke | Frontend HTTP 200; unauthenticated API/settings HTTP 401; proxied health HTTP 503 correctly reported the intentionally absent PostgreSQL/Redis services. Production network guard active, rules-only processing, external AI unavailable. |

The sync-to-action test uses the actual Nest HTTP application, local text parsers, rule extraction/linking/actions and PostgreSQL through PGlite. Google uses synthetic fixture adapters and job dispatch uses an in-memory queue adapter. With the production transport guard installed, eight source records yield **4 links, 2 conflicts, 3 coverage gaps and 9 prioritized actions after two explicit human reviews**. The automatic stage keeps its two uncertain documents in review. A separate end-to-end case saves a provider label through the correction API, extracts a different value from a later source, checks application audit, and verifies that deleting the rule stops reuse. Another regression migrates an existing account while preserving manual overrides and handled history and quarantining legacy facts.

The isolated startup smoke does not establish a live Google OAuth connection or test a running PostgreSQL/Redis service. No live Google account or Windows installation was exercised here. Real native bilingual OCR is verified by the separate evaluator above. The delivered `verification/` directory contains the actual test, build, type-check, source/dependency guard, startup, evaluation and synthetic action-demo outputs.

## Reproduction and primary references

```powershell
pnpm install --frozen-lockfile
pnpm check:no-ai
pnpm typecheck
pnpm test
pnpm build
pnpm eval:extraction --report=extraction-evaluation.json
```

- [Tesseract installation](https://tesseract-ocr.github.io/tessdoc/Installation.html)
- [Tesseract language data](https://tesseract-ocr.github.io/tessdoc/Data-Files.html)
- [Tesseract command-line usage](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html)
- [Google server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [PostgreSQL pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html)
- [PostgreSQL pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html)
