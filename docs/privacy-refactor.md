# CareDesk local-first privacy refactor

> Historical report. The current release has one rules extractor, no model endpoints and explicitly selected Supabase storage over verified TLS. See the [current deployment guide](supabase-deployment.md) and [upgrade guide](supabase-upgrade.md). The optional-model modes and measurements below describe an earlier release only.

This report describes the privacy refactor after the model-free Phase 2 release. Earlier [Phase 2 results](phase2-verification.md) remain a historical record; the current verification results belong in this report.

## What was inspected

The preceding release had explicit local extraction rules, PDF/DOCX readers, deterministic person assignment/linking/action rules and fixed English/Hindi alert templates. Images were manual-review placeholders. Search was lexical. The frontend's “draft” state meant an editable document form; there was no first-class inbox triage or renewal-email/checklist/parent-message draft service.

This update preserves the action engine and adds the requested extraction strategies, local OCR, consent/redaction boundary, triage, template drafts and Settings UI. It adds no message sending, autonomous Google polling or action dashboard.

## Processing architecture

The `Extractor` interface returns the same structured output schema, confidence, short evidence, review reasons and strategy diagnostics. Source/correction revision context travels with processing; raw text never enters queue payloads.

| Strategy | Behavior | Failure path |
| --- | --- | --- |
| `RulesExtractor` | Local readers, Tesseract `eng+hin`, document keywords, explicit labels and Indian date/amount parsing | Ambiguity, missing data, truncation or unreliable OCR requires review |
| `LocalModelExtractor` | The same local preparation followed by a verified loopback Ollama model, strict JSON and grounded evidence | Flagged rules fallback; no external fallback |
| `HybridExtractor` | Rules first, then redaction/gateway only for complete low-confidence text with consent | The rules result remains available for review when blocked or unsuccessful |

Deterministic normalization, aliases, Hindi transliteration and fuzzy scoring assign records to family members after extraction. Uncertain assignments stay unassigned. Persistence saves bounded facts/evidence/chunks; linking and action rules use eligible current records. Confidence is a rule/model score, not a calibrated probability.

### Local OCR

A bounded local worker receives image/PDF bytes in memory. Tesseract reads stdin and emits TSV through stdout; scanned PDF pages are rendered in memory first. Input size, output size, image dimensions, pages and process time are limited. The worker receives a small environment instead of API/database secrets, and source-bearing OCR diagnostics are not retained.

Both `eng` and `hin` language data must already be installed. CareDesk performs no automatic downloads. Missing tools/languages, low OCR confidence, oversized inputs and incomplete scans become explicit review reasons. Original bytes are not written to storage, Redis or an external-AI payload.

### Local model boundary

Only an HTTP origin on literal loopback or `localhost` is accepted. `localhost` is normalized to loopback. The direct HTTP adapter does not use environment proxies, follow redirects or resolve arbitrary remote hosts. Credentials, paths and query strings in the configured origin are rejected.

Before sending document text, the adapter requires `/api/status` to report `cloud.disabled=true` and rejects remote/cloud model metadata. Ollama must run with `OLLAMA_NO_CLOUD=1` and an installed local model. An unverifiable status fails closed. The local service remains a trusted process on the operator's host; this application is not an operating-system network sandbox for arbitrary executables.

Structured output is schema-validated, with source quotes, date roles and factual grounding checked locally. One local retry is permitted for an invalid result. The normal confidence, assignment and review rules still apply. Missing model availability is not reported as a successful model run.

Model-written summary prose is discarded. Summaries are built locally from the document type and an explicit source `Product`/`Plan` label, so an invented product name cannot create a fallback link between documents.

## Consent and one-time approvals

Google source consent is separate from external-AI consent. Migration `0004_local_first_privacy.sql` gives every existing/new account `local_only=true` and `allow_external_ai=false`.

| Gate | Default | Effect |
| --- | --- | --- |
| `EXTRACTION_MODE` | `rules` | Selects the server's extractor |
| `LOCAL_ONLY_MODE` | `false` | Allows account choice; `true` overrides all accounts and blocks external AI |
| Account Local-only | On | Blocks this account's external extraction and wording requests |
| Account Allow external AI | Off | Requires deliberate opt-in |
| External key/model | Empty | Provider is unavailable until explicitly configured |
| Document approval | Absent | A current purpose-specific permission is required |

Hybrid extraction additionally requires complete readable text and confidence strictly below `HYBRID_CONFIDENCE_THRESHOLD`. Turning Local-only off alone does not enable external AI. User consent cannot override the server lock.

Each approval belongs to one account/item, identifies `extraction` or `draft_polish`, and is tied to source content and correction versions. It lasts at most **30 minutes** and permits **one attempt**. A new approval revokes the prior unused permission for that document/purpose. One purpose cannot authorize the other.

Tenant foreign keys and a unique one-send-per-approval constraint enforce ownership and single use. Opt-out revokes approvals. Changed sources/corrections make older approvals stale. Automatic replacement of an existing extraction advances its review version after authorized dispatch, invalidating older forms, cached drafts and unused approvals.

Source fetching also checks the approved revision: Drive inventory uses Google's file version and checksum when available, metadata is checked before and after downloading, and returned bytes are size/checksum validated. Gmail checks the returned message ID, internal date and subject against the queued revision before reading the body. A changed source is rejected instead of being sent under an earlier approval.

The gateway atomically consumes approval and commits a prepared audit row before networking. It then locks/rechecks account policy, item scope/revision and approval immediately before dispatch. A later opt-out cannot admit a new request through an earlier unlocked check. Requests already dispatched cannot be recalled. External failures are never retried automatically; another attempt needs another approval.

## Redaction and restoration

The gateway accepts only a registered, frozen `RedactorService` payload. Raw strings and forged client objects cannot bypass this boundary. The optional external adapter uses the fixed Anthropic endpoint, redirect rejection, a response-size bound and a timeout.

Supported family names/aliases, labelled/prose names, Indian phone formats, emails, addresses, Aadhaar/PAN, policy/account/reference numbers and registrations become randomized typed placeholders. The mapping stays in a local in-memory `WeakMap`; it is not serialized to a queue, sent, logged or persisted.

Restoration checks every token against the current request and rejects unknown, modified or injected placeholders. Restored fields must still pass schema/grounding validation and persistent ID masking. Stored sensitive reference numbers remain last-four suffixes.

This is pseudonymization, not a promise of anonymity. Dates, amounts, medical/financial facts and context can remain identifying. Unsupported or unresolved identity contexts stay local. The UI explains what may remain before approval.

## Audit data

`audit_log` stores account/item/approval references, purpose, provider/model, SHA-256 of the **redacted user text**, UTF-8 byte count, timestamps and bounded dispatch status/failure code. It stores neither the text nor the mapping. The hash covers the user-text payload, not HTTP credentials or every wrapper field. Randomized placeholders can produce different hashes for repeated processing of the same original.

States distinguish prepared, dispatching, succeeded, failed and blocked attempts. A denial before reservation need not create a row; this is a dispatch audit, not a record of every local permission check. Provider errors are converted to safe messages because raw provider diagnostics can echo source text or credentials.

## Triage and drafts

Triage uses document keywords and exact sender-domain allow-lists only. It performs no model call. The list starts empty; unlisted/malformed Gmail senders require review. Display names, suffix lookalikes and implicit subdomains do not confer allow-list status. Sender matching is a signal, not proof of authenticity, coverage or payment.

Renewal email, checklist and parent-message drafts are fixed English/Hindi templates filled from structured fields. Missing fields stay visibly unknown. Responses include source IDs and revision information. Draft bodies are returned for copying/review, not saved as draft records or sent to anyone. No Gmail compose/send scope is added.

External wording polish needs a separate `draft_polish` approval. Identifiers and factual slots are protected; placeholder counts and literal facts must survive restoration. Accepted wording is also restricted to the original or a finite set of authored formal/friendly variants. A provider cannot add “the premium has been paid” merely by retaining the same numbers. Arbitrary rewrites are rejected and the local template remains available. Polished text still requires human review.

## Stored data and network flows

CareDesk stores:

- Account email/Google identity, encrypted refresh token, language, privacy choices and sender allow-list.
- Family names, aliases and dates of birth.
- Source configuration, Google IDs/links, redacted titles and processing metadata.
- Extracted fields, bounded evidence/search chunks, masked references, corrections, links and action decisions.
- Email sender, subject and date, plus a redacted excerpt capped at **1,500 characters**.
- Approval and audit metadata.

It does not persist original files, full email bodies, embeddings, redaction mappings, raw external request/response bodies or draft bodies. Validated model-derived fields can be persisted as normal extraction records; “no raw response body” does not mean those structured results are discarded.

| Destination | Data | Default |
| --- | --- | --- |
| Google OAuth/Drive/Gmail | Sign-in exchanges, source IDs and Gmail queries; responses supply selected source content | Read-only source connection remains networked |
| PostgreSQL | Stored records listed above | New configuration uses loopback; an existing remote connection stays remote |
| Redis | Account/item/source-revision job identifiers | New configuration uses loopback; no document bodies in jobs |
| Local model service | Prepared document text | Only in `local` mode through the verified loopback adapter |
| External AI | Redacted text and fixed task/schema instructions | Blocked until every consent/document/server gate passes |

Local-first does not remove Google or relocate an existing Supabase database. Settings reports the actual PostgreSQL/Redis locations and enumerates these flows. External AI receives nothing with default account settings. Changing a connection URL does not copy or delete existing data.

### Data deletion

Settings reuses `DELETE /api/users/me` with an explicit confirmation, then clears client state/session. Account-owned family/source records, extractions, chunks, links/actions, approvals and audit history cascade on deletion. Queue work is removed where possible; active work rechecks ownership before saving or external dispatch.

Original Google files/messages remain. Deletion cannot recall an earlier provider request or remove the host's previous backups. The confirmation explains those limits.

## Evaluation method

```powershell
pnpm eval:caredesk --report=caredesk-evaluation.json
```

The default runs rules, local and hybrid on the eight synthetic fixtures using actual readers/strategies, assignment, linking and action rules. `--mode=rules|local|hybrid` selects one. It never substitutes expected extraction responses or inserts human corrections silently.

| Metric | Definition |
| --- | --- |
| Accuracy | Exact equality on ten factual fields per fixture (80 comparisons); summary/confidence are outside the denominator |
| Issues caught | Observed action signatures in the independently listed expected issue set |
| False alarms | Observed signatures absent from that expected set |
| Time/document | Average elapsed reader/extractor/assignment time for this run/host |

Unresolved reviews defer gaps and count as not-yet-caught issues, not false alarms. The JSON includes actual strategy usage, fallbacks, per-field differences and review/unavailable reasons. A separate compiled end-to-end test covers persistence, HTTP/consent and the final feed after explicit synthetic reviews.

The evaluator forces external AI off, even when `.env` contains keys. Hybrid therefore measures the default consent-blocked rules path; it is not an external-model accuracy measurement. A completely unavailable local model reports accuracy/issues/latency as **not measured**, with attempted timing retained separately. Do not present rules fallback as model accuracy.

`--strict` makes unavailable modes, differences, missed issues or false alarms a nonzero result. Without it, limitations remain visible and pipeline errors still return nonzero. This small synthetic benchmark is not a population accuracy or latency guarantee.

## Verification results

The recorded `pnpm test` run passed **474 tests across 34 test files**. The compiled API end-to-end suite passed eight tests, including the privacy, retry/revision, drafts and human-confidence regressions. `pnpm typecheck` and the complete production `pnpm build` also passed. The frontend build reported non-blocking dependency annotation and bundle-size warnings. This is synthetic integration evidence, not a live Google-account test.

An isolated `pnpm dev` startup smoke returned HTTP 200 for the web app and HTTP 401 for unauthenticated account/privacy endpoints, including through the Vite proxy. The health endpoint correctly reported HTTP 503 with PostgreSQL and Redis deliberately absent, rules mode selected and external AI blocked. Workers were disabled for this startup check; it does not establish live database, Google login or browser-layout readiness.

The actual `eval:caredesk` run exercised all three configured strategies on eight fixtures, with no external requests allowed or made:

| Mode | Exact field accuracy | Issues caught automatically | False alarms | Time/document | What was measured |
| --- | --- | --- | --- | --- | --- |
| Rules | 78/80 (97.5%) | 5/9 | 0 | 115.670 ms | Actual readers and rules; 6/8 documents completed automatically |
| Local | Not measured | Not measured | Not measured | Not measured | No usable loopback Ollama server; rules fallbacks are not model scores |
| Hybrid | 78/80 (97.5%) | 5/9 | 0 | 80.094 ms | Default external-blocked rules path; 6/8 documents completed automatically |

Timing is from one sequential eight-fixture pass, with different cache/worker warm-up conditions. The faster hybrid row does not demonstrate a faster algorithm or measure an external model. It follows the same rules path in this run.

Two exact field comparisons differ from the fixture expectations:

- `lab-mom-hi.person_name`: the rules retain the source spelling `सावित्री`; the expected string is `Savitri`. Alias/transliteration matching can still assign the person correctly.
- `renewal-self-unpaid.expiry_date`: the source labels `01/11/2026` as a **previous policy** expiry. The extractor withholds it from the current expiry field; the older fixture expects `2026-11-01`.

Four expected issues remain deferred in the automatic-only comparison while documents need review. They are not counted as false alarms. In the separate end-to-end fixture flow, explicit synthetic human reviews produce the final **four links, two conflicts, three gaps and nine actions** from eight items; six items complete automatically and two require review. No external calls occur there either.

The actual OCR worker reported missing Hindi (`hin`) language data in this environment. A local model was unavailable. Successful Hindi OCR and local-model accuracy are therefore unmeasured. Transport mocks test schema/privacy/error branches; they are not substituted for those missing measurements. The tests do not verify the user's live Google/Supabase/Redis connections or browser appearance.

## Reproduction and references

See [the Windows upgrade guide](local-first-upgrade.md) for the existing installation and the root README for fresh setup.

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm eval:caredesk --report=caredesk-evaluation.json
```

Use installed local OCR/model software for a real local-mode benchmark. Tests using synthetic transport responses validate branches and privacy controls, not model accuracy.

- [Official Tesseract installation](https://tesseract-ocr.github.io/tessdoc/Installation.html)
- [Tesseract command-line usage](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage)
- [Tesseract language data](https://tesseract-ocr.github.io/tessdoc/Data-Files.html)
- [Ollama Windows setup](https://docs.ollama.com/windows)
- [Ollama cloud-disable guidance](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
