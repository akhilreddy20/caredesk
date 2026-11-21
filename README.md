# CareDesk — local-only paperwork processing

CareDesk turns selected family Google Drive files and Gmail messages into records, cross-source links, coverage gaps, mismatches and due-date actions. Uncertain OCR, names, dates and document types require human review.

**This release has one extractor, `LocalRulesExtractor`, and no LLM integration.** Documents, drafts and search requests are processed locally. Google OAuth, Drive and Gmail are the only permitted external application services. PostgreSQL and Redis must use loopback connections. Installing dependencies, Docker images and OCR language data is a separate setup step.

The flow is **Google sign-in → family/source selection → Sync and process → review uncertain fields → prioritized actions through `GET /api/actions`**. Review also provides English/Hindi template drafts and source-label learning. Settings shows the fixed local-only policy, sender domains, reusable correction rules, audit history and data deletion.

Existing installations should follow [the Windows upgrade guide](docs/local-only-upgrade.md). The previous release's optional model modes and consent switches are retired.

## Repository

| Path | Responsibility |
| --- | --- |
| `apps/web` | React/TypeScript/Vite/Tailwind/RTK Query: onboarding, sources, review and settings |
| `apps/api` | NestJS REST, Google OAuth, BullMQ, local readers/OCR, rules, corrections, linking, actions and keyword search |
| `packages/shared` | Domain/Zod contracts, Indian date/amount utilities and correction-rule types |
| `supabase/migrations` | Immutable sequential migrations; `0005_local_correction_rules.sql` adds local learning/audit and `0006_mask_vehicle_identifiers.sql` masks retained vehicle identifiers |
| `fixtures/classifier-training.json` | Separate synthetic corpus for the local TF-IDF/logistic classifier |
| `fixtures/local-only` | English/Hindi scans and separate correction-learning training/held-out fixtures |
| `scripts/eval-extraction.mjs` | Field/type/person/review evaluation and before/after corrections |
| `scripts/check-no-ai.mjs` | Source/dependency policy check, also run by CI |
| [`docs/local-only-refactor.md`](docs/local-only-refactor.md) | Architecture, boundaries and current verification report |
| [`docs/local-only-upgrade.md`](docs/local-only-upgrade.md) | Windows upgrade, explicit database transfer and OCR setup |

Earlier reports remain historical. Their counts, model modes and OCR limitations do not describe this release.

## 1. Prerequisites

- Node.js **22.12 or newer** and pnpm **11.25.0** (`npm install --global pnpm@11.25.0` if needed).
- Docker with Compose for the supplied local PostgreSQL/Redis, or equivalent loopback services.
- A Google Cloud project with a Web application OAuth client and test users.
- **Native Tesseract with English (`eng`) and Hindi (`hin`) data** for scans/photos. Text PDFs, DOCX and emails work without OCR; unreadable content remains reviewable.

Use the repository root for commands. No local language-model server or external model credential is required.

## 2. New installation

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
if (Test-Path -LiteralPath .env) {
    throw "Preserve the existing .env and follow docs/local-only-upgrade.md."
}
Copy-Item .env.example .env
pnpm secrets:generate
```

Copy the generated `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` into `.env`, then fill the Google credentials below. Keep the encryption key stable while existing database records contain encrypted refresh tokens.

```dotenv
LOCAL_POSTGRES_PASSWORD=caredesk-local-dev
DATABASE_URL=postgresql://caredesk:caredesk-local-dev@127.0.0.1:5432/caredesk
DATABASE_SSL_MODE=disable
REDIS_URL=redis://127.0.0.1:6379
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
CLASSIFICATION_CONFIDENCE_THRESHOLD=0.7
```

For a new database, change the example password in both settings together if desired. Docker initialization variables do not reset passwords in an existing volume.

```powershell
docker compose up -d
pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Migration failed." }
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173). The browser calls same-origin `/api`; Vite proxies to the loopback NestJS service on port 3001. Use `localhost` consistently for cookie behavior. Production requires HTTPS and secure cookies.

Compose binds PostgreSQL and Redis to `127.0.0.1`; named volumes preserve their data. The PostgreSQL image includes pgvector for the historical migrations. Current search stores no embeddings. Never remove volumes as part of an upgrade.

**Remote Supabase/PostgreSQL and Redis URLs are rejected.** Retaining existing remote records requires an explicit export/restore into a compatible local database. A new URL selects another database; it does not transfer or delete records. See [local storage preparation](docs/local-only-upgrade.md#3-prepare-local-storage).

## 3. Google Cloud setup

Google access remains read-only and requires a network connection for sign-in and sync.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a development project.
2. Under **APIs & Services → Library**, enable **Google Drive API** and **Gmail API**.
3. Open **Google Auth Platform** (or **OAuth consent screen**). Fill the app name/contact information, choose the **External** audience and keep publishing status **Testing**.
4. Add each demo account under **Test users**.
5. Declare the scopes:

| Scope | Purpose |
| --- | --- |
| `openid` | Verified Google identity |
| `https://www.googleapis.com/auth/userinfo.email` | Account email |
| `https://www.googleapis.com/auth/userinfo.profile` | Basic sign-in scope |
| `https://www.googleapis.com/auth/drive.readonly` | Read Drive files |
| `https://www.googleapis.com/auth/gmail.readonly` | Read Gmail without modifying/sending messages |

6. Create an **OAuth client ID → Web application**. Add JavaScript origin `http://localhost:5173` and redirect URI **`http://localhost:3001/api/auth/google/callback`** exactly.
7. Put the client ID and secret in `.env`:

```dotenv
GOOGLE_CLIENT_ID=YOUR_CLIENT_ID.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=YOUR_CLIENT_SECRET
GOOGLE_REDIRECT_URI=http://localhost:3001/api/auth/google/callback
WEB_ORIGIN=http://localhost:5173
API_ORIGIN=http://localhost:3001
COOKIE_SECURE=false
```

No Drive write, Gmail modify, compose or send scope is requested. Folder/query selection limits CareDesk's inventory; it does not narrow Google's granted account-wide read-only permission. Restricted scopes require a verification process for production use; keep the demo in Testing with test users. Testing refresh tokens for these data scopes can expire, requiring another sign-in.

Primary references: [server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server), [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), [refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).

## 4. Local OCR

Use the Windows installation route linked by the [official Tesseract documentation](https://tesseract-ocr.github.io/tessdoc/Installation.html). Install both `eng` and `hin`, then check:

```powershell
tesseract --version
tesseract --list-langs
```

If the executable is not on PATH:

```powershell
& "C:\Program Files\Tesseract-OCR\tesseract.exe" --list-langs
```

```dotenv
OCR_ENABLED=true
TESSERACT_PATH="C:/Program Files/Tesseract-OCR/tesseract.exe"
OCR_TIMEOUT_MS=30000
OCR_MAX_PAGES=10
```

Scanned PDF pages are rendered in memory. Images undergo grayscale, bounded scaling, small-angle deskew and thresholding before Tesseract runs through pipes with `eng+hin`. TSV supplies line positions and OCR confidence. Dimensions, pixels, pages, output and processing time are bounded. Original and OCR temporary files are not persisted by this pipeline. Low-confidence, partial or missing OCR requires review.

`OCR_ENABLED=false` permits text-only operation while installing OCR. CareDesk performs no automatic language-data download. See [language data](https://tesseract-ocr.github.io/tessdoc/Data-Files.html) and [command-line usage](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html).

## 5. Classification, fields and confidence

`LocalRulesExtractor` is the sole `Extractor` implementation. The existing result envelope carries structured fields, review reasons and local processing metadata. The interface remains extensible without a network implementation.

Classification combines exact sender-domain provider hints, weighted English/Hindi keywords and a small local TF-IDF/multinomial-logistic classifier for weak ambiguous signals. It trains deterministically from the separate fixture training corpus and caches parameters in memory. It scores document categories without generating text. A sender alone cannot establish document type. Below the classification threshold, type becomes `other` and requires review.

Starter provider profiles cover Star Health, HDFC ERGO, LIC, SBI, BESCOM and Parivahan/transport documents. They provide synonyms, anchors and limited adjacent-line layout hints before generic fallback. They are tested starter configurations, not a promise to cover every real provider layout.

Dates use explicit Indian numeric/English/Hindi formats, labelled context and nearby candidates. Issue, cover-start, expiry and payment-due roles remain distinct; conflicts require review. Amounts support ₹/Rs./INR, Indian commas and lakh/crore. Sensitive references and vehicle registrations are stored and displayed using last-four suffixes. The full registration exists only transiently during local extraction; the server computes a user-scoped HMAC fingerprint for linking and coverage checks. A suffix alone never establishes a vehicle match. Person assignment uses aliases, normalization, Hindi transliteration and fuzzy score/margin checks.

Factual evidence includes a masked snippet and source line, plus page when available. DOCX/email text has no reliable physical page, so page is null. OCR evidence includes confidence. Overall confidence combines classification, label strength, candidate agreement and OCR quality; it is not a calibrated probability. Below **0.7**, or with no expiry on an expiring type, a record requires review and cannot drive a confident alert.

## 6. Learn from corrections

Document review can teach the provider/sender label that held a verified corrected value. The server checks retained original source evidence before saving a reusable rule.

Rules store **labels and corroborated position hints**, never the corrected literal. The next document's value is read afresh. Conflicts with another candidate or existing anchored facts require review. A field without retained supporting text can still be manually corrected, but cannot teach a reusable rule from an invented label.

Learning commits atomically with the correction. Creation, reinforcement, application and deletion are audited. Repeated edits of the same source are not independent training examples. Settings lists rules and permits deletion; lifecycle audit remains until account deletion.

`PATCH /documents/:id/fields` accepts optional `learn: [{field,label,page?,line?}]` alongside the relevant field correction. Existing required request fields are unchanged.

## 7. Triage, drafts, links, actions and search

Select a Drive folder and Gmail query, then **Sync and process**. Supported direct-folder files are PDF, JPG/PNG and DOCX. Nested folder traversal, Google-native Docs/Sheets and Gmail attachment-body extraction remain outside this phase. The default query is `{renewal premium policy invoice "due date" report} newer_than:2y`.

Triage uses keywords and an account sender allow-list. The list starts empty; unfamiliar/malformed senders require review. A matching domain is a signal, not email authentication or proof of coverage/payment.

Renewal emails, checklists and parent messages use local English/Hindi templates for review/copying. Linking, mismatch/gap detection and alerts use deterministic rules/templates. Search returns keyword excerpts and source links. No LLM supplies extracted fields, links, action wording, drafts or search answers.

BullMQ jobs contain identifiers, not document bodies. Workers run in the API process and retry transient failures with bounded backoff. Daily actions rebuild at **06:00 Asia/Kolkata** while API/Redis are running; Google sync is explicitly requested.

## 8. API and stored data

Routes use `/api`, the authenticated httpOnly cookie and CSRF protection for mutations.

| Route | Purpose |
| --- | --- |
| `POST /sync`, `GET /items` | Inventory, processing and previews |
| `GET /documents/:id` | Current fields/versions, evidence positions and original link |
| `PATCH /documents/:id/fields` | Corrections/review and optional rule-learning metadata |
| `POST /documents/:id/reprocess` | Retry a current source/correction revision |
| `GET /documents/:id/drafts?kind=...&language=...` | Local renewal/checklist/parent template |
| `GET/PATCH /privacy/settings` | Fixed local-only policy, disclosures and sender domains |
| `GET /correction-rules`, `GET /correction-rules/audit` | Reusable labels and lifecycle/application history |
| `DELETE /correction-rules/:id` | Delete an owned rule |
| `GET /actions`, `PATCH /actions/:id` | Existing prioritized feed and decisions |
| `GET /family/:id/overview` | Grouped documents and coverage |
| `GET /search/ask?q=...` | Keyword excerpts and source links |
| `DELETE /users/me` | Delete account-owned records, learned rules and audit history |

Historical privacy tables are preserved. Creating external approvals, disabling Local-only and requesting external draft polishing are rejected. Reading old audit rows cannot revive permissions.

Stored data comprises account identity/encrypted refresh token, family names/aliases/DOB, source configuration/IDs/links, masked metadata, fields, short evidence/chunks, corrections, rules/audit, links and actions. Emails retain sender, subject, date and a masked excerpt capped at **1,500 characters**. Originals, full email bodies and generated draft bodies are not persisted. Google originals and operator backups are separate from CareDesk account deletion.

Upgrading quarantines older extractions without local-rules provenance, preserves their fields/corrections and queues fresh local processing. Affected active alerts remain resolved until trusted local rules rebuild them; handled history remains. Retained manual corrections require fresh confirmation after reprocessing.

## 9. Network and dependency guard

The API installs a guard before application startup. Supported Node transports allow only CareDesk's exact Google OAuth/Drive/Gmail hosts/paths and configured loopback database/Redis connections. Arbitrary HTTP destinations, local model endpoints, remote storage and redirects to unapproved destinations are blocked. The OCR worker installs its own guard.

This is an application-process boundary, **not an operating-system firewall**. It does not sandbox arbitrary replacement native executables or unrelated software. Use trusted installed Tesseract and host controls for stronger deployment isolation.

`pnpm check:no-ai` checks application source, manifests and the lockfile/dependency tree for prohibited AI SDKs/network paths. CI also runs guard regression tests. New code must retain this boundary and the single local extractor.

## 10. Verify and evaluate

```powershell
pnpm check:no-ai
pnpm typecheck
pnpm test
pnpm build
pnpm eval:extraction --report=extraction-evaluation.json
```

The evaluator uses actual local readers/extraction/assignment on synthetic fixtures, including English/Hindi scans. It reports per-field accuracy, document-type accuracy, person-assignment accuracy, review rate, timing and failures. A separate experiment feeds **five corrections** for one synthetic provider and measures **four other documents** before/after learning. Corrected training documents are excluded from the held-out comparison; classifier training data is separate as well.

See [the verification report](docs/local-only-refactor.md#verification-results) for recorded results and limitations. Fixture scores demonstrate behavior and do not establish accuracy on arbitrary paperwork.

## Troubleshooting

`.env.example` lists supported configuration. The browser uses same-origin `/api` and has no remote API-base setting.

| Symptom | Action |
| --- | --- |
| Startup rejects modes | Set exactly `EXTRACTION_MODE=rules` and `LOCAL_ONLY_MODE=true`. |
| Startup rejects storage URL | Restore into or select loopback storage; remote connections are prohibited. |
| OCR unavailable | Verify executable path and both `eng`/`hin` language files. |
| A date/amount stays blank | Inspect its source role; ambiguous/unsupported anchors are not guessed. |
| Learning is rejected | Select a literal retained-source label and a uniquely supported corrected value. |
| Save/retry returns 409 | Reload; source, correction version or a learned rule changed concurrently. |
| Gmail needs review | Review the source or add its exact sender domain, then explicitly retry. |
| Gaps are deferred | Finish inventory and resolve uncertain/failed records. |
| Search finds no answer | Try literal keywords; only eligible current excerpts are searched. |
| Data appears empty after changing URL | A different database was selected; URLs do not transfer data. |

Unknown dates and ages remain unknown. Extraction remains one record per file/message. Unsupported layouts, unreadable scans, ambiguous names and factual disagreements require human review.
