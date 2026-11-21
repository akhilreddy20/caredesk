# Phase 2 verification — no AI models

> Historical release record. Use the [current Supabase upgrade guide](supabase-upgrade.md) and [deployment guide](supabase-deployment.md). The current release keeps native local OCR and one rules extractor, with no language-model path; the measurements below belong to the earlier Phase 2 source.

Verified on **21/11/2026** against the CareDesk repository copy in this workspace. The Windows folder `C:\Users\Akhil B\Downloads\CareDesk` was not mounted here. These results describe the updated source and synthetic tests; connected Google/Supabase/Redis services must still be checked on the user's installation.

## Results

| Check | Observed result |
| --- | --- |
| `pnpm test` | **331 tests passed across 24 files** |
| `pnpm typecheck` | Shared package, API and web passed |
| Compiled end-to-end fixture flow | Real parser, persistence, HTTP review and action rules passed |
| `pnpm eval:extraction` | **78/80 factual fields matched (97.5%); two explicit comparison failures; exit 1** |
| Evaluator mode | `deterministic_rules`; no scripted extraction responses and no model calls |
| Unexpected outbound fetch attempts during the fixture pipeline | **0**; the test rejects unexpected fetch calls |
| `pnpm build` | Shared package, API and web production builds passed |
| `pnpm dev` launch smoke | Web 200, unsigned private API 401, health 503 with deliberately absent database/Redis |
| Live Google OAuth, Supabase and Redis | Not exercised against the user's configured accounts/services in this environment |

The two evaluator failures are documented below. An evaluator exit 1 is an honest exact-field mismatch report, not a failed test suite. No AI-provider credentials are needed or used. The eight synthetic cases do not establish extraction accuracy across arbitrary Indian paperwork.

The development smoke used synthetic configuration without live database or Redis services. Its health response correctly reported `processingMode: rules`, `externalAi: false` and a degraded state. This verifies process startup and routing, not the user's configured connections. The production build completed with nonblocking Zod annotation and bundle-size warnings. Browser visual QA was unavailable; no visual-verification claim is made.

## What changed

Anthropic extraction, vision, answer generation and alert rewording were removed. Voyage embeddings and semantic retrieval were removed. Their SDK/configuration paths and scripted model-response fixtures were deleted. All runtime processing uses ordinary text readers, explicit field rules, deterministic matching/linking, fixed English/Hindi alert templates and PostgreSQL full-text search.

Scans and images do not get automatic interpretation. An unreadable source produces a valid empty record with `manual_entry_required`, and the web review form lets its owner inspect the Google source and enter or confirm fields. Images are not downloaded for this purpose; PDF bytes are read transiently to determine whether useful text is available. An incomplete or ambiguous record does not establish missing coverage.

The original migrations stay unchanged. Migration `0003_model_free_processing.sql` removes unused embedding columns/index and changes wording metadata for deterministic templates. It preserves stored family members, source settings, extracted facts, corrections, short chunks, links and user action decisions. The historical vector extension remains installed because other applications may use it; CareDesk no longer calls an embedding service or runs vector retrieval.

## End-to-end fixture result

The test runs the compiled NestJS application with its real authentication, CSRF and DTO validation. All three SQL migrations execute in PGlite/PostgreSQL. Real PDF/DOCX readers and the actual rules parser process the synthetic text sources. Google source access and queue dispatch use local fixture adapters; they do not replace extracted field outputs. The image creates an empty review record without reading pixels.

Two HTTP review submissions deliberately confirm the unreadable household record and the notice that contains a historical expiry. Until these reviews finish, coverage gaps stay deferred. The test checks the final links and actions after review.

| Output | Count |
| --- | ---: |
| Source items and structured records | 8 |
| Records assigned to family members before manual review | 7 |
| Records automatically completed | 6 |
| Records needing review before human confirmation | 2 |
| Explicit human review submissions | 2 |
| Records still needing review afterward | 0 |
| Cross-source/person links after review | 4 |
| Conflicts after review | 2 |
| Coverage gaps after review | 3 |
| Prioritized actions after review | 9 |

The links connect Dad's renewal notice and receipt to his Drive policy, Self's motor renewal notice to its policy, and Mom's Hindi lab report to Mom.

The two conflicts remain concrete:

- Dad's Drive policy expires on **15/12/2026**, while its linked Gmail notice states **20/12/2026**.
- The linked receipt records **₹18,000**, while the renewal notice requests **₹18,420**.

The gaps are Mom's missing verified current health insurance, plus missing current motor insurance and PUC for the registration in her RC. Alerts report missing connected records; they do not assert that coverage cannot exist elsewhere.

### Prioritized fixture feed

| Severity | Kind | Result |
| --- | --- | --- |
| Critical | Overdue | Self's motor insurance expired on 01/11/2026 |
| Critical | Payment due | Self's premium is due on 25/11/2026, without a matching receipt |
| Critical | Missing | Current PUC for Mom's RC registration not found |
| Critical | Missing | Current motor insurance for Mom's RC registration not found |
| Critical | Missing | Verified current health insurance for Mom not found |
| Warn | Payment due | Dad's ₹18,420 notice is due on 10/12/2026; the differing receipt does not prove this payment |
| Warn | Expiring | Dad's recorded policy expiry is 15/12/2026 |
| Warn | Mismatch | Receipt and notice amounts differ |
| Warn | Mismatch | Linked expiry dates differ |

Ordering is severity, then due date, then stable ID. Rows tied on severity and date can appear in a different relative order in a newly seeded database.

## Extraction accuracy and comparison failures

The evaluator calls the **actual local parser** on checked-in synthetic text sidecars, plus the metadata-only image case. Reader behavior is exercised separately by the end-to-end pipeline. No expected extraction is substituted as the parser's response.

The unchanged metric scores ten factual fields per case: `doc_type`, `person_name`, `provider`, `reference_last4`, `amount`, `issue_date`, `expiry_date`, `due_date`, `covered_persons` and `vehicle_reg`. Eight fixtures therefore produce 80 comparisons. Summary, confidence and evidence are diagnostics and must pass schema validation. The optional `coverage_start_date` is also schema/evidence validated when present; it is not added to this existing accuracy denominator.

**Observed exact-match result: 78/80 (97.5%).**

| Fixture / field | Reference | Actual local parser output | Explanation |
| --- | --- | --- | --- |
| `lab-mom-hi.person_name` | `Savitri` | `सावित्री` | The parser preserves the name exactly as written. The alias matcher still assigns the report to Mom. |
| `renewal-self-unpaid.expiry_date` | `2026-11-01` | `null` | The source calls this a **previous-policy** expiry. Historical context cannot automatically establish a current expiry. The notice requires review. |

The benchmark references were retained so these differences stay visible. The unreadable image's expected output was explicitly changed when vision was removed: document type `other`, no inferred facts, confidence 0 and no evidence. Correctly declining to interpret an image is a safe review outcome; it is not image-recognition accuracy.

The `confidence` field is a deterministic rule-completeness score, not a calibrated probability. Unsupported labels, ambiguous values, contextual/example dates, unparsed coverage ranges and truncated input stay under review. The parser extracts an explicit coverage-start date separately from the issue date and never calculates one from a duration or issue date.

## Important regression coverage

The passing tests cover:

- PostgreSQL constraints, ownership/RLS, account deletion and preservation of earlier-phase data through migrations.
- Explicit Indian/Hindi dates and currency formats; no date guessing from duration or email headers; historical/example/negated date contexts; separate coverage-start evidence.
- Source-script names, aliases, transliteration-aware matching and ambiguous household names.
- Policy/notice/receipt matching, renewal-cycle boundaries, mismatches, future coverage and conservative gap detection while documents remain unresolved.
- Stable action deduplication, handled/snoozed decisions and deterministic English/Hindi templates.
- Manual creation/completion of unreadable records, safe source links, masked references, redacted quotes and exclusion of full email bodies.
- Corrections with provenance, canonical corrected search excerpts, literal keyword citations and tenant isolation.
- Source/correction revisions, stale review saves, durable queue recovery and safe terminal worker failure states.

The review UI always sends the quoted ETag from `GET /api/documents/:id` in `If-Match`. Direct API callers should also send it for protection against editing an already superseded read. The header remains optional for compatibility; the write path independently checks source scope/current revision and uses a correction/source-version compare-and-set to reject changes during saving.

## Reproduce

Run each command from the repository root:

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm demo:phase2
pnpm eval:extraction --report=extraction-report.json
```

The evaluator intentionally exits 1 for the two comparison differences above; inspect its report rather than substituting mock outputs. The old `--mock` flag is accepted only as an alias for this same local parser. `modelAccuracyMeasured` is false because no model is used.

For the delivered update, follow [the model-free upgrade guide](model-free-upgrade.md). For connected processing, preserve the existing `.env`, Google credentials, database CA and `DATABASE_SSL_MODE=verify-full`; install dependencies, start Redis, apply migration 0003, and restart CareDesk. Click **Sync and process**, then complete the review form for uncertain items. No Anthropic/Voyage key or model download is required. Hosted Google/Supabase infrastructure remains outside the local application, even though AI-provider transfers have been removed.
