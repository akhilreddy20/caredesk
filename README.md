# CareDesk — model-free paperwork processing with PostgreSQL

CareDesk turns selected family Google Drive files and Gmail messages into records, cross-source links, coverage gaps, mismatches and due-date actions. Uncertain OCR, names, dates and document types require human review.

This repository contains application source and explicitly synthetic regression fixtures. Keep real family documents, Google credential downloads, private keys and populated environment files outside Git. The only tracked environment template is `.env.example`; copy it to a private `.env` for development or `.env.production` for the existing Docker deployment.

**This release has one extractor, `LocalRulesExtractor`, and no LLM integration.** OCR, extraction, drafts and search run on the CareDesk application host. Retained records can use PostgreSQL in the supplied private Docker deployment, Supabase, or Amazon RDS over verified TLS; loopback PostgreSQL is also supported. Google OAuth, Drive and Gmail remain read-only integrations, and Redis runs locally or on the supplied private Docker network. Installing dependencies, Docker images and OCR language data is a separate setup step.

The flow is **Google sign-in → family/source selection → Sync and process → review uncertain fields → prioritized actions through `GET /api/actions`**. Review also provides English/Hindi template drafts and source-label learning. Settings shows the fixed no-AI policy, actual storage destination, sender domains, reusable correction rules, audit history and data deletion.

Existing installations should follow [the Supabase Windows upgrade guide](docs/supabase-upgrade.md). For a live HTTPS application, follow [the deployment guide](docs/supabase-deployment.md). Supabase supplies the database; the Node API/frontend/worker and Redis still need a continuously running host. The source update does not create or deploy that host.

For the temporary AWS event **without creating an RDS database**, follow [the existing-server storage guide](docs/aws-event-no-rds.md). It runs plain PostgreSQL and password-protected Redis over verified TLS in private Docker networks on the existing EC2 server, with persistent volumes and a fresh full-text schema. It creates no AWS resources or public endpoint. Existing EC2, disk and network usage can still incur charges; event funding must be confirmed with the organizers. The [earlier event preparation guide](docs/aws-event-demo.md) retains optional RDS connection details and read-only resource discovery.

The [Phase 3 template patch](docs/phase3-templates.md) adds four file-based draft types with linked-source citations. Follow [its Windows upgrade guide](docs/phase3-templates-upgrade.md) when updating the Supabase release. The [Supabase verification report](docs/supabase-verification.md) records that earlier release's 581 application tests, five policy checks, startup observations and deployment limitations.

If that patch reports a missing `vehicle.test.ts` and conflicts in `draft-templates.ts` and the shared index, use the [earlier-Supabase compatibility update](docs/phase3-templates-compatibility.md). It includes the missing vehicle-privacy prerequisite and requires `pnpm db:migrate` before starting the app.

The [Phase 4 patch](docs/phase4-local-intake.md) adds metadata-only triage with an account-scoped content-hash cache, a temporary photo-quality/local-OCR check, and an evaluation page comparing generic rules, provider profiles and learned corrections on the same fixtures. Use [the Phase 4 Windows upgrade guide](docs/phase4-upgrade.md) for this release and [the demo walkthrough](docs/phase4-demo.md) for the correction moment. The current checkout still ingests from Drive/Gmail: WhatsApp, camera/PWA intake, forwarding and chat-export adapters are not present. The photo check does not save a document or connect those channels.

## Repository

| Path | Responsibility |
| --- | --- |
| `apps/web` | React/TypeScript/Vite/Tailwind/RTK Query: onboarding, sources, review, photo quality, evaluation and settings |
| `apps/api` | NestJS REST, Google OAuth, BullMQ, local readers/OCR, rules, corrections, linking, actions and keyword search |
| `packages/shared` | Domain/Zod contracts, Indian date/amount utilities and correction-rule types |
| `supabase/migrations` | Immutable sequential migrations; `0005_local_correction_rules.sql` adds local learning/audit and `0006_mask_vehicle_identifiers.sql` masks retained vehicle identifiers |
| `supabase/baselines` | Fresh full-text schema baseline; existing databases retain their original migration history |
| `fixtures/classifier-training.json` | Separate synthetic corpus for the local TF-IDF/logistic classifier |
| `fixtures/local-only` | English/Hindi scans and separate correction-learning training/held-out fixtures |
| `scripts/eval-extraction.mjs` | Same-fixture generic/profile/correction evaluation and a published synthetic report |
| `scripts/check-no-ai.mjs` | Source/dependency policy check, also run by CI |
| `Dockerfile`, `docker-compose.production.yml` | Node.js 22 app/frontend/worker image, bundled English/Hindi OCR, private Redis; hosted database |
| `docker-compose.event.yml`, `scripts/setup-event-storage.sh`, `scripts/event-storage-run.sh` | Temporary event storage on the existing server: plain PostgreSQL, TLS Redis, private credentials and live verification |
| `.env.example` | Complete configuration template with placeholders, local defaults and production overrides |
| [`docs/supabase-deployment.md`](docs/supabase-deployment.md) | Current Supabase, production Docker, HTTPS and Google setup |
| [`docs/supabase-upgrade.md`](docs/supabase-upgrade.md) | Windows patch/full-source upgrade and deliberate database selection |
| [`docs/aws-event-demo.md`](docs/aws-event-demo.md), `scripts/aws-event-inspect.sh` | AWS event preparation, RDS TLS configuration and read-only existing-resource discovery |
| [`docs/local-only-refactor.md`](docs/local-only-refactor.md) | Previous release's extraction architecture and measured fixture baseline |

Earlier reports remain historical. Their former model modes and loopback-only storage restriction do not describe the current deployment policy.

## 1. Prerequisites

- Node.js **22.12 or newer** and pnpm **11.25.0** (`npm install --global pnpm@11.25.0` if needed).
- A PostgreSQL connection: the private event Docker service, Supabase direct/session pooler, or an Amazon RDS endpoint on port 5432, with verified TLS and the correct CA; loopback PostgreSQL is available for development.
- Docker with Compose for development Redis or the production application/Redis stack.
- A Google Cloud project with a Web application OAuth client and test users.
- **Native Tesseract with English (`eng`) and Hindi (`hin`) data** for scans/photos. Text PDFs, DOCX and emails work without OCR; unreadable content remains reviewable.

Use the repository root for commands. No local language-model server or external model credential is required.

## 2. New installation

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
if (Test-Path -LiteralPath .env) {
    throw "Preserve the existing .env and follow docs/supabase-upgrade.md."
}
Copy-Item .env.example .env
pnpm secrets:generate
```

Copy the generated `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` into `.env`, then fill the Supabase and Google credentials. Keep the encryption key stable for existing encrypted refresh tokens and protected vehicle identities. Copy the actual database URL from Supabase **Connect → Session pooler**, or use the direct endpoint when reachable. Download the project CA from **Database Settings → SSL Configuration** to `certs/supabase-ca.crt`.

```dotenv
DATABASE_URL=postgresql://postgres.PROJECT_REF:URL_ENCODED_PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA=certs/supabase-ca.crt
REDIS_URL=redis://127.0.0.1:6379
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
CLASSIFICATION_CONFIDENCE_THRESHOLD=0.7
```

Replace the URL placeholders with your dashboard values, using the database password with reserved characters percent-encoded. Do not use a Supabase API key. The CA path can be empty when the certificate chain is already trusted by Node. Keep verification enabled and remove SSL parameters from the URL; `sslmode=no-verify` is not supported. See [Supabase TLS and connection details](docs/supabase-deployment.md#2-select-the-supabase-connection).

```powershell
docker compose up -d redis
if ($LASTEXITCODE -ne 0) { throw "Redis did not start." }
pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Migration failed." }
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173). The browser calls same-origin `/api`; Vite proxies to the loopback NestJS service on port 3001. Use `localhost` consistently for cookie behavior. Production requires HTTPS and secure cookies.

This development command starts Redis on loopback; PostgreSQL is the selected Supabase project. For optional entirely local development, the original Compose file still includes PostgreSQL: select its loopback URL, `DATABASE_SSL_MODE=disable`, an empty CA path and matching local password, then start its `postgres` service. The PostgreSQL image includes pgvector for historical migrations, although current search stores no embeddings. Preserve existing volumes during upgrades.

Supabase direct/session PostgreSQL, standard Amazon RDS instance/cluster endpoints, and the exact private Docker service `postgres:5432` are supported with certificate verification. The event setup also permits authenticated `rediss://redis:6379` with its generated CA loaded at Node startup. Only the exact configured storage socket is permitted at runtime. Arbitrary remote database hosts, transaction-pooler port 6543 and managed Redis hosts are not enabled. A new URL selects another database; it does not transfer or delete records. See [existing-data choices](docs/supabase-upgrade.md#3-keep-or-select-the-supabase-database-deliberately).

For a fresh empty database, `pnpm db:migrate` applies the full-text baseline and the later numbered migrations without creating the vector extension. Existing installations keep their original checksum-verified migration chain; the baseline does not rewrite or remove it. See [migration behavior](docs/aws-event-demo.md#fresh-database-and-existing-installations).

## Environment variables

The root `.env.example` documents every application setting plus the optional Compose password and OCR language-data directory. Non-secret local defaults are supplied; credential fields contain replacement instructions. Do not commit the filled file or put credentials in frontend code.

| Group | Variables | Purpose |
| --- | --- | --- |
| Application | `NODE_ENV`, `PORT`, `WEB_ORIGIN`, `API_ORIGIN` | Runtime mode, listening port and allowed application origins |
| PostgreSQL | `DATABASE_URL`, `DATABASE_SSL_MODE`, `DATABASE_SSL_CA` | Selected database connection and certificate verification |
| Local services | `REDIS_URL`, `LOCAL_POSTGRES_PASSWORD` | BullMQ Redis and the optional development PostgreSQL container |
| Google OAuth | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Read-only Google sign-in and source access |
| Session/encryption | `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, `COOKIE_SECURE`, `SESSION_TTL_SECONDS` | Session protection, token encryption and cookie lifetime |
| Local rules | `EXTRACTION_MODE`, `LOCAL_ONLY_MODE`, `CLASSIFICATION_CONFIDENCE_THRESHOLD` | Fixed rules/no-AI mode and review threshold |
| OCR | `OCR_ENABLED`, `TESSERACT_PATH`, `TESSDATA_PREFIX`, `OCR_TIMEOUT_MS`, `OCR_MAX_PAGES` | Installed local OCR engine, languages and bounded processing |
| Input limits | `GOOGLE_DOWNLOAD_MAX_BYTES`, `EXTRACT_MAX_INPUT_CHARS`, `SYNC_MAX_ITEMS_PER_SOURCE` | Download, text and inventory limits |
| Worker | `WORKER_ENABLED`, `WORKER_CONCURRENCY` | Existing in-process BullMQ worker controls |
| Person matching | `PERSON_MATCH_THRESHOLD`, `PERSON_MATCH_MARGIN` | Minimum alias-match score and separation from alternatives |

`TESSDATA_PREFIX` is optional and inherited by the isolated OCR process. Leave it empty when the installed language data is found automatically. Ordinary OS variables such as `PATH` and `SystemRoot` are inherited from the host and do not belong in the application template. No browser-side secret or external AI key is required.

## Live HTTPS deployment

The production image builds the frontend and serves it through Nest from the same origin as `/api`. It includes native Tesseract `eng+hin`, the classifier corpus, runtime storage policy and migration runner. API and BullMQ workers run continuously in one process; Redis has a private internal Docker network and persistent volume.

Configure `.env.production` from `.env.example`, applying its production overrides: one HTTPS origin for `WEB_ORIGIN` and `API_ORIGIN`, secure cookies, the container CA path and an exact Google HTTPS callback. Keep existing encryption keys when upgrading. On a Linux host, the current Compose workflow is:

```bash
# Create a private production file only when one does not already exist.
if [ ! -e .env.production ]; then
  cp .env.example .env.production
fi
chmod 600 .env.production
mkdir -p certs
# Fill credentials and apply the production overrides before the commands below.
docker compose --env-file .env.production -f docker-compose.production.yml config --quiet
docker compose --env-file .env.production -f docker-compose.production.yml build app
docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps app pnpm db:migrate
docker compose --env-file .env.production -f docker-compose.production.yml up -d
docker compose --env-file .env.production -f docker-compose.production.yml ps
```

The app binds to the host's loopback port 3001; configure an HTTPS reverse proxy before exposing it. Migrations do not run automatically per container. Follow [the complete deployment steps](docs/supabase-deployment.md) for production overrides, Google callbacks and the proxy. Image creation and live account/domain checks must run in the deployment environment. This is the existing combined app/worker Compose stack, not an AWS deployment.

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

No Drive write, Gmail modify, compose or send scope is requested. Folder/query selection limits CareDesk's inventory; it does not narrow Google's granted account-wide read-only permission. Keep a private demo in Testing with listed test users; authorization/refresh tokens for these scopes expire after seven days. A public HTTPS deployment must address restricted-scope verification unless an exception applies, and server access/storage can require a security assessment. See the [production Google setup](docs/supabase-deployment.md#7-configure-google-for-the-deployed-origin).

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

Renewal emails, document-specific checklists, short parent messages and payment notes use local English/Hindi JSON templates for review/copying. Drafts fill slots from current extracted fields and linked policy/notice/receipt records; they include source links and field-level provenance. Conflicting values remain unknown, and the latest dated premium receipt stays separate from a notice's stated amount. Copying refreshes the draft and requires another review if its content or sources changed.

Language files live in `apps/api/src/drafts/i18n/`. Adding a validated language file and rebuilding/restarting makes that language available in the selector without changing renderer code. **Human native-speaker review of Hindi is pending**, visibly marked in the UI; use [the review sheet](docs/hindi-template-review.md). This checkout provides preview/copy, not a separate draft approve/edit/dismiss state machine. The patch preserves existing workflow behavior; see [the template contract and scope](docs/phase3-templates.md).

Linking, mismatch/gap detection and alerts use deterministic rules/templates. Search returns keyword excerpts and source links. No LLM supplies extracted fields, links, action wording, drafts or search answers.

BullMQ jobs contain identifiers, not document bodies. Workers run in the API process and retry transient failures with bounded backoff. Daily actions rebuild at **06:00 Asia/Kolkata** while API/Redis are running; Google sync is explicitly requested.

## 8. API and stored data

Routes use `/api`, the authenticated httpOnly cookie and CSRF protection for mutations.

| Route | Purpose |
| --- | --- |
| `POST /sync`, `GET /items` | Inventory, processing and previews |
| `GET /documents/:id` | Current fields/versions, evidence positions and original link |
| `PATCH /documents/:id/fields` | Corrections/review and optional rule-learning metadata |
| `POST /documents/:id/reprocess` | Retry a current source/correction revision |
| `GET /documents/:id/drafts?kind=...&language=...` | Local renewal/checklist/parent/payment template and source metadata |
| `GET /documents/drafts/languages` | Installed template languages and human-review status |
| `POST /capture/preview` | Temporary authenticated JPEG/PNG quality/OCR check; no document ingestion or retained image |
| `GET /evaluation/report` | Validated synthetic same-fixture comparison; missing/stale reports are disclosed |
| `GET/PATCH /privacy/settings` | Fixed no-AI policy, storage disclosures and sender domains |
| `GET /correction-rules`, `GET /correction-rules/audit` | Reusable labels and lifecycle/application history |
| `DELETE /correction-rules/:id` | Delete an owned rule |
| `GET /actions`, `PATCH /actions/:id` | Existing prioritized feed and decisions |
| `GET /family/:id/overview` | Grouped documents and coverage |
| `GET /search/ask?q=...` | Keyword excerpts and source links |
| `DELETE /users/me` | Delete account-owned records, learned rules and audit history |

Historical privacy tables are preserved. Creating external approvals, disabling Local-only and requesting external draft polishing are rejected. Reading old audit rows cannot revive permissions.

Stored data comprises account identity/encrypted refresh token, family names/aliases/DOB, source configuration/IDs/links, masked metadata, fields, short evidence/chunks, corrections, rules/audit, links and actions. With Supabase selected, those records leave the application host for the configured database over verified TLS. Emails retain sender, subject, date and a masked excerpt capped at **1,500 characters**. Originals, full email bodies and generated draft bodies are not persisted. Google originals and operator backups are separate from CareDesk account deletion.

Upgrading quarantines older extractions without local-rules provenance, preserves their fields/corrections and queues fresh local processing. Affected active alerts remain resolved until trusted local rules rebuild them; handled history remains. Retained manual corrections require fresh confirmation after reprocessing.

## 9. Network and dependency guard

The API installs a guard before application startup. Supported Node transports permit CareDesk's exact Google OAuth/Drive/Gmail hosts/paths, the configured verified Supabase direct/session connection (or loopback PostgreSQL), and loopback Redis or the supplied private `redis:6379` service. Arbitrary HTTP destinations, model endpoints, unconfigured storage hosts and redirects to unapproved destinations are blocked. The OCR worker installs its own guard. `LOCAL_ONLY_MODE=true` retains the no-AI restriction while the chosen Supabase database remains hosted storage.

This is an application-process boundary, **not an operating-system firewall**. It does not sandbox arbitrary replacement native executables or unrelated software. Use trusted installed Tesseract and host controls for stronger deployment isolation.

`pnpm check:no-ai` checks application source, manifests and the lockfile/dependency tree for prohibited AI SDKs/network paths. CI also runs guard regression tests. New code must retain this boundary and the single local extractor.

## 10. Verify and evaluate

```powershell
pnpm check:no-ai
pnpm typecheck
pnpm test
pnpm build
pnpm eval:extraction --report=extraction-evaluation.json
pnpm eval:caredesk
pnpm demo:correction
```

The evaluator uses actual local readers/extraction/assignment on synthetic fixtures, including English/Hindi scans. It reports per-field accuracy, document-type accuracy, person-assignment accuracy, review rate, timing and failures. All three comparison modes score **the same 16 documents and 160 fields**. Five separate teaching corrections are excluded from that score; the four held-out documents have different values. Classifier training data is separate as well. The original eight fixtures and two scans retain their source metadata; the extra inline texts explicitly model synthetic email messages as documented in the report.

`pnpm eval:caredesk` publishes the validated aggregate report for `/evaluation`. It requires working local English/Hindi OCR and does not read database or OAuth credentials from `.env`. Install the language data first; an unavailable engine does not produce a successful published result. `TESSDATA_PREFIX` may point to an already installed data directory. `pnpm eval:extraction` still prints a diagnostic report without publishing; `--strict` also fails on measured field mismatches. The evaluation page describes the fixture-run scope of its **0 bytes to AI services** line. This does not claim zero Google or configured Supabase traffic.

`pnpm demo:correction` runs the existing local HTTP/database integration example: confirm a source-backed date, learn its label, process a different value from the same sender, then delete the rule and verify it stops applying. It uses synthetic records and does not send a message.

See [the Phase 4 verification report](docs/phase4-verification.md) for this release's measurements, failures and limitations. The [prior extraction report](docs/local-only-refactor.md#verification-results) remains a historical baseline. Fixture scores demonstrate behavior and do not establish accuracy on arbitrary paperwork or prove a live cloud deployment.

## Troubleshooting

`.env.example` lists supported configuration. The browser uses same-origin `/api` and has no remote API-base setting.

| Symptom | Action |
| --- | --- |
| Startup rejects modes | Set exactly `EXTRACTION_MODE=rules` and `LOCAL_ONLY_MODE=true`. |
| Startup rejects storage URL | Use the dashboard's Supabase direct/session endpoint on port 5432 with verified TLS, or an allowed local service. |
| Database certificate-chain error | Configure the trusted project CA and exact hostname; do not disable verification. |
| Production frontend is missing | Build the web/API/shared assets or rebuild the supplied Docker image before `pnpm start`. |
| OCR unavailable | Verify executable path and both `eng`/`hin` language files. |
| A date/amount stays blank | Inspect its source role; ambiguous/unsupported anchors are not guessed. |
| Learning is rejected | Select a literal retained-source label and a uniquely supported corrected value. |
| Save/retry returns 409 | Reload; source, correction version or a learned rule changed concurrently. |
| Gmail needs review | Review the source or add its exact sender domain, then explicitly retry. |
| Gaps are deferred | Finish inventory and resolve uncertain/failed records. |
| Search finds no answer | Try literal keywords; only eligible current excerpts are searched. |
| Data appears empty after changing URL | A different database was selected; URLs do not transfer data. |

Unknown dates and ages remain unknown. Extraction remains one record per file/message. Unsupported layouts, unreadable scans, ambiguous names and factual disagreements require human review.
