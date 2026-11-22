# Phase 4 verification and limits

Verified on **22/11/2026** using Node.js **24.22.3**, pnpm **11.25.0** and native Tesseract **5.5.0** with installed English/Hindi language data. These results concern the supplied synthetic fixtures and this source checkout. No personal documents or live Google/Supabase credentials were used for the evaluation.

## Same-fixture comparison

Command: `pnpm eval:caredesk --report=.artifacts/phase4-evaluation.json`, with `TESSDATA_PREFIX` pointing to the already installed local language data in the verification environment.

All three stages score **the same 16 documents × 10 factual fields = 160 comparisons**: eight original fixtures, two readable English/Hindi scans, two explicit provider-anchor examples and four correction hold-outs. The five teaching documents are excluded. The classifier's training corpus is also separate. Missing answers and documents requiring review remain in the denominator.

| Measurement | Generic rules | Provider profiles | After five corrections |
| --- | ---: | ---: | ---: |
| Exact field accuracy | 145/160 — **90.63%** | 153/160 — **95.63%** | 157/160 — **98.13%** |
| Document type | 15/16 — 93.75% | 15/16 — 93.75% | 15/16 — 93.75% |
| Person assignment | 15/16 — 93.75% | 16/16 — 100% | 16/16 — 100% |
| Needs review | 10/16 — 62.50% | 8/16 — 50.00% | 4/16 — 25.00% |
| Processing failures | 0 | 0 | 0 |
| Mean milliseconds/document | 224.600 | 225.825 | 225.862 |

The same locally acquired text/OCR is reused across all three stages. Each timing includes that shared acquisition duration plus the stage's extraction time; these are fixture timings on one host, not throughput measurements or production latency guarantees. English/Hindi scans were actually read by Tesseract. No OCR mock supplied the evaluation text.

The two extra provider examples deliberately exercise provider anchors; they are coverage examples, not independently sampled evidence of population-wide improvement. Inline correction cases explicitly model decoded messages from `notice@suraksha.example` with a health-policy subject. Inline provider cases use their declared subjects and `documents@fixtures.example`. Those two domains are benchmark-only sender allow-list entries. Original text and expected field values were not changed to produce the comparison, and the original eight plus two scan inputs retain their original metadata.

The fixture identity is `b7e019efd85fdf53b1d037d7b597126a977f831a39fe3a7d0ff02e9503c262e7`. The checked-in aggregate report includes the configuration, runtime fingerprint and full method limitations. The evaluator also prints expected-versus-actual differences in its detailed JSON/console output.

### Remaining field mismatches

After correction learning, three of the 160 comparisons still differ from the expected fixtures:

| Fixture / field | Expected | Actual and behavior |
| --- | --- | --- |
| `lab-mom-hi` / person name | `Savitri` | `सावित्री`; source-script name retained and the correct mother assigned |
| `blurry-warranty` / document type | `other` | `warranty`; OCR reads the heading, but missing person/expiry and low extraction confidence retain `needs_review` |
| `renewal-self-unpaid` / expiry | `01/11/2026` | Unknown; the label refers to a **previous** policy, so it is not promoted to a current expiry date |

The four review cases are the blurry warranty, the historical-expiry notice and the two readable scans. The scans' scored fields are correct, but their unchanged generic source title lacks a supported metadata keyword; the conservative triage warning still requires review. A high field score therefore does not imply that every document is automatically accepted.

The normal evaluator reports these differences and exits successfully once its required OCR and publication checks pass. **Strict evaluation is not a clean pass**: `--strict` treats the disclosed field mismatches as failures. No expected result was rewritten to hide them.

## Correction moment

On the four held-out documents from the synthetic provider, field accuracy changes from **36/40 (90%) to 40/40 (100%)** after five separate source-backed corrections. Review drops from four documents to zero. The learned rule stores the label **Cover checkpoint**, not the corrected date.

The evaluation report also records a separate single-correction replay: confirm **25/01/2027**, then read a distinct next document's **25/07/2027** expiry correctly.

`pnpm demo:correction` exercises the actual HTTP correction and reprocessing path with an isolated PostgreSQL test engine: confirm **20/12/2026**, learn the source label, read **28/12/2026** from a later notice by the same sender, delete the rule, and confirm that reprocessing no longer applies it. Its one selected integration test passed. Google fetches are synthetic adapters in this test; it does not connect to the user's account or send a message.

## No-AI and privacy checks

The fixture run recorded **zero parent-process fetch, HTTP, HTTPS or socket attempts** with the production network guard installed. The separate OCR worker also installs the guard and invokes the installed local Tesseract binary through stdin/stdout. The public report's line is consequently scoped to that run:

**Data that left the server: 0 bytes to AI services.**

This is not a claim that all deployment traffic is zero. The application still uses the authorized Google APIs and the chosen Supabase database over verified TLS. The guard protects supported Node transports; it is not an operating-system firewall or a sandbox for arbitrary replacement executables.

`pnpm check:no-ai` passed across **141 runtime source files**, workspace manifests, the lockfile and **436 installed dependency directories**. No prohibited AI SDK was detected. No dependency versions or lockfile entries changed for Phase 4.

The triage cache stores account-scoped hashes and bounded rule decisions, never bodies or originals. Tests cover current sender settings, content changes, per-account separation, limits, expiry, returned-object mutation and deletion. A job that resumes after account deletion must revalidate the account before it can repopulate the cache.

## Automated checks

| Check | Result |
| --- | --- |
| API/unit/integration suite | **752 tests passed in 50 files** |
| No-AI policy regression suite | **5 passed** |
| Client image-quality helper suite | **16 passed** |
| TypeScript checks | Shared, API and web passed |
| Production build | Shared, API and web built successfully |
| `pnpm demo:correction` | One selected real HTTP/database integration test passed; the other eight tests in its file were intentionally not selected |

The API suite includes metadata triage/cache, capture authentication/CSRF/multipart handling, image bounds and cleanup, evaluation schema/fingerprint/report serving, extraction modes, existing linking/action rules, corrections, database migrations and end-to-end processing. The production web build retains a bundle-size warning; it does not fail the build. Dependency comment-annotation warnings are also retained in the raw build log.

### Real capture OCR smoke check

The compiled `CaptureService` was exercised with the real extractor, native OCR and network guard. Only synthetic inputs were used:

| Input | Result | OCR confidence | Original retained |
| --- | --- | ---: | --- |
| Clear English scan, camera origin label | Readable | 92.73% | No |
| Clear Hindi scan, saved-WhatsApp origin label | Readable | 92.35% | No |
| Blank image | Retake | Unknown; no readable text | No |

Each request's input buffer was cleared on completion. The service writes no original file, database row or queue job, and the response contains no extracted personal fields. This does not claim secure erasure of every JavaScript or transport buffer. HTTP authentication and upload limits are covered separately by the automated tests. A `whatsapp` origin label is not a WhatsApp connection.

### Browser verification limit

The attempted Chromium check was blocked **before any page opened** because this execution environment denied Chromium's required Unix socket (`Operation not permitted`). There are **zero completed browser checks and no screenshots**. Type checking, source review and the 16 image-helper tests passed; they are not a substitute for an executed browser interaction test. The reusable synthetic browser harness and its blocked result are retained in the package verification files. Desktop/mobile layout, physical-camera behavior and full UI interaction still need a browser-capable host.

## Package applicability and remaining scope

The packaging checks reconstruct four prior release baselines, check/apply/reverse-check the corresponding complete patches, and compare the result with the release target. The old local-only guide and a synthetic existing `.env` are deliberately preserved; an unknown runtime conflict must fail its check without changes. Exact revisions and checks are in the ZIP's verification manifest.

Phase 4 itself adds no migration. The combined earlier-Supabase path includes the already released `0006` vehicle-privacy prerequisite, so the Windows guide runs migrations before startup. Existing encryption keys, Supabase selection and TLS configuration are preserved.

This checkout has Drive/Gmail ingestion. It does **not** contain the earlier-mentioned WhatsApp webhook, camera/PWA ingestion, email-forwarding gateway or chat-export parser, and no concrete adapter specification was available. The reusable quality component and ephemeral check are implemented; they do not constitute those missing intake channels. Scheduling, escalation, channels and other workflows absent from this baseline were not invented. Existing templates, source review, local extraction/linking/actions, settings and deletion remain in place.

Human native-speaker Hindi review remains pending. No live cloud deployment, user's Windows filesystem, Supabase account, WhatsApp session or physical camera was accessed during this verification.
