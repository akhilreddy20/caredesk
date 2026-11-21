# CareDesk — Phase 2, without AI models

CareDesk helps an adult manage their family's paperwork from another city. Phase 2 turns selected Drive files and Gmail messages into structured records, family assignments, cross-source links, coverage gaps, and a prioritized action feed through the REST API.

**Working flow:** sign in with Google → add Dad, Mom, and Self → choose a Drive folder and Gmail query/label → preview source metadata → click **Sync and process** → review uncertain records → read the prioritized feed through `GET /api/actions`.

The application uses ordinary text readers, explicit parsing rules, deterministic family matching, fixed English/Hindi alert templates, and PostgreSQL keyword search. **No language model, embedding model, OCR model, Anthropic SDK, or Voyage request is used.** No AI-provider credentials are required. Photos and unreadable scans are completed through the document review form; their missing fields are never invented.

The frontend provides sign-in, onboarding, source previews, sync, and a document-review screen. The action feed and family coverage remain API features; a new action dashboard and outbound notifications are outside this update. Rules run after processing and daily. Google source inventory starts explicitly with sync.

## Repository

| Path | Responsibility |
| --- | --- |
| `apps/web` | React, TypeScript, Vite, Tailwind, Redux Toolkit and RTK Query |
| `apps/api` | NestJS REST API, Google OAuth, source inventory, BullMQ workers, extraction, linking, actions and search |
| `packages/shared` | Shared domain types, DTO contracts, Zod schemas and formatting utilities |
| `supabase/migrations` | PostgreSQL schema, tenant constraints, RLS and keyword search index |
| `scripts/migrate.mjs` | Transactional SQL migrations with checksums and a database lock |
| `scripts/eval-extraction.mjs` | Expected-versus-actual extraction evaluation over synthetic fixtures |
| `fixtures` | Synthetic family, source files and independently checked expected fields |
| `docs/architecture.md` | Phase 1 architecture reference; Phase 2 decisions and API additions are described below |
| `docs/manual-verification.md` | Phase 1 Google sign-in and source-preview checklist |
| `docs/verification.md` | Phase 1 verification record; use the Phase 2 commands below for current checks |
| `docs/phase2-verification.md` | Phase 2 test results, fixture actions, accuracy limits, and remaining live-service checks |
| `.env.example` | Complete local configuration template |
| `docker-compose.yml` | Local Redis service |

## 1. Prerequisites

- Node.js **22.12 or newer**.
- pnpm **11.25.0**, pinned by the root `packageManager` field. If pnpm is missing, run `npm install --global pnpm@11.25.0`.
- Docker with Compose for local Redis, or an existing Redis instance.
- A Supabase Postgres project with permission to install the `vector` extension and run migrations. PostgreSQL 15+ and pgvector 0.5.0+ are required.
- A Google Cloud project and a Google account with Gmail and Drive that you can add as a test user.
- No AI API key, model download, or GPU is required.

Open the repository root in VS Code. Every command below runs from that directory. The frontend and API are separate processes launched together by `pnpm dev`.

## 2. Install and create configuration

```bash
pnpm install
cp .env.example .env
pnpm secrets:generate
```

On Windows PowerShell, use `Copy-Item .env.example .env` in place of `cp` if needed. The secret generator provides the values for `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY`; copy them into `.env`. Keep `.env` local and never commit it.

The encryption key is exactly **32 random bytes encoded as base64**. It encrypts Google refresh tokens using AES-256-GCM. Keep it stable while the database contains encrypted tokens; replacing it requires users to reconnect their Google accounts. `JWT_SECRET` signs CareDesk session and OAuth-flow tokens.

### Upgrade an existing CareDesk folder on Windows

For the delivered ZIP/patch, follow the [model-free upgrade guide](docs/model-free-upgrade.md), including its backup and patch-applicability checks.

Preserve your existing `.env`, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, Google credentials, database URL, and downloaded database CA certificate. Merge any missing variables from `.env.example` into that existing `.env`. Remove obsolete Anthropic/Voyage/LLM/embedding settings if present; the application no longer reads them. `EXTRACT_MAX_INPUT_CHARS=40000` replaces the old text-limit name. Copying the template over your working configuration would replace those values with placeholders.

Stop the old dev server before updating files. After applying the update:

```powershell
Set-Location "C:\Users\Akhil B\Downloads\CareDesk"
pnpm install
docker compose up -d redis
pnpm db:migrate
pnpm dev
```

The original `0001_caredesk_phase1.sql` and `0002_processing_actions.sql` stay unchanged. The new `0003_model_free_processing.sql` removes unused embedding columns and their index, and enables deterministic template wording. Family records, source settings, extracted facts, corrections, short chunks, links and handled/snoozed decisions are retained. Keep the database and Redis data volumes when upgrading. The build cleans obsolete compiled API modules before compiling.

## 3. Configure Supabase Postgres

1. Create a Supabase project and save its database password.
2. In the project's **Connect** dialog, copy the **Direct connection** URI. If your machine cannot reach IPv6 hosts, use the **Session pooler** URI instead. Copy its actual host and username; the pooler username differs from the direct-connection username. Avoid the transaction pooler for this setup. [Supabase connection guidance](https://supabase.com/docs/guides/database/connecting-to-postgres)
3. Put that URI in `DATABASE_URL`. Percent-encode reserved characters in the password, such as `@`, `:`, `/`, and `#`.
4. Keep `DATABASE_SSL_MODE=verify-full`. If certificate verification requires your project's CA, download its root certificate from **Database settings → SSL Configuration**, save it locally, and set `DATABASE_SSL_CA` to its **absolute** path. The application and migration runner verify both the certificate chain and hostname. [Supabase SSL guidance](https://supabase.com/docs/guides/platform/ssl-enforcement)
5. Remove `sslmode`, `sslcert`, `sslkey`, `sslrootcert`, and `ssl` parameters from the URL; use the explicit environment variables so URL options cannot silently weaken verification.

Example shape only — obtain the actual values from your project:

```dotenv
DATABASE_URL=postgresql://postgres:ENCODED_PASSWORD@db.PROJECT_REF.supabase.co:5432/postgres
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA=/absolute/path/to/supabase-ca.crt
```

Leave `DATABASE_SSL_CA` empty if the server's certificate already chains to a trusted root. On Windows an absolute path such as `C:/Users/you/certs/supabase-ca.crt` is suitable. `DATABASE_SSL_MODE=disable` is only for a PostgreSQL instance on localhost. This repository uses Supabase as a PostgreSQL host; it does not use Supabase Auth or expose a database/service-role key to the browser.

Historical migrations enable pgvector, so a fresh installation still needs the extension while replaying those immutable migrations. Migration 0003 removes CareDesk’s vector columns/index. Runtime search uses PostgreSQL `tsvector` with a GIN index, with no embedding requests. The global vector extension is left installed because other applications in the same database may depend on it.

## 4. Set up Google Cloud OAuth

### Enable the APIs

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and select or create a development project, for example `CareDesk Demo`.
2. Under **APIs & Services → Library**, enable **Google Drive API**.
3. Enable **Gmail API** in the same project.

### Configure consent and test users

1. Open **Google Auth Platform**. Some Console layouts expose the same configuration under **APIs & Services → OAuth consent screen**.
2. Fill out **Branding** with the app name `CareDesk`, a support email, and developer contact details.
3. Set the audience/user type to **External** and keep the publishing status **Testing**.
4. Add the Google accounts that will use the demo under **Audience → Test users**. Include the account you will use to sign in locally.
5. Under **Data Access → Add or remove scopes**, declare:

| Scope | Purpose |
| --- | --- |
| `openid` | Verified Google identity |
| `https://www.googleapis.com/auth/userinfo.email` | Account email |
| `https://www.googleapis.com/auth/userinfo.profile` | Basic sign-in identity scope |
| `https://www.googleapis.com/auth/drive.readonly` | List and read Drive files without editing them |
| `https://www.googleapis.com/auth/gmail.readonly` | Search and read Gmail messages without modifying or sending them |

The authorization request may use the standard shorthand `email` and `profile` for the two identity scopes. No Drive write, Gmail modify, compose, or send scopes are requested. See Google's [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes).

### Create the OAuth client

1. Open **Clients → Create client**, or **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Choose **Web application**.
3. Add the authorized JavaScript origin:

   ```text
   http://localhost:5173
   ```

4. Add this exact authorized redirect URI:

   ```text
   http://localhost:3001/api/auth/google/callback
   ```

5. Copy the client ID and client secret into `.env`:

   ```dotenv
   GOOGLE_CLIENT_ID=YOUR_CLIENT_ID.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=YOUR_CLIENT_SECRET
   GOOGLE_REDIRECT_URI=http://localhost:3001/api/auth/google/callback
   WEB_ORIGIN=http://localhost:5173
   API_ORIGIN=http://localhost:3001
   COOKIE_SECURE=false
   ```

The redirect URI must match exactly, including scheme, port, path, and trailing slash. CareDesk performs the code exchange on the server, requests offline access, and stores only the encrypted refresh token. [Google web-server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server)

### Testing-mode limits

`drive.readonly` and `gmail.readonly` are restricted scopes. Keep this demo in Testing with explicitly added test users. A public launch requires a separate review of Google's verification requirements; server access to restricted data can require a security assessment. [Restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

For an External OAuth app in Testing that requests these scopes, Google refresh tokens expire after **seven days**. Sign in again when the connection expires or is revoked. The app should show a reconnect message; it cannot make a Testing refresh token permanent. [Google refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)

Folder/query selection limits what CareDesk inventories. Google's granted read-only scopes still cover the connected account; the folder picker is not a narrower Google OAuth permission.

## 5. Configure local parsing

Only this optional parsing limit is needed:

```dotenv
EXTRACT_MAX_INPUT_CHARS=40000
```

Text PDFs use `pdf-parse`; DOCX uses `mammoth`; email bodies are decoded and HTML is stripped in the backend. The parser looks for explicit labels and supported English/Hindi document terms, dates, amounts, persons, providers and references. Zod validates every record. Ambiguous values remain null and require review. The `confidence` field is a deterministic rule-completeness score, not a measured probability of correctness.

Dates must follow supported current-document labels. A previous-policy, illustrative or negated expiry is not automatically treated as the current expiry. The optional `coverage_start_date` is parsed only from an explicit coverage/policy start, risk commencement or valid-from label, with its own evidence. It is separate from `issue_date`; the parser never calculates it from issue date or policy duration. Unparsed coverage ranges and terms require review.

Images are not downloaded for machine interpretation: a metadata-only review record links back to Drive. PDFs must be downloaded transiently to inspect their text; scanned/partially scanned/locked PDFs are flagged for manual review. No OCR or vision fallback is installed. Full original files and full email bodies are never saved in CareDesk.

Both sync and search run without provider keys. No mock output is used in runtime. Redis and PostgreSQL are still required for processing. Removing AI does not make hosted Supabase local: extracted records still go to the configured database. To keep backend processing and storage on your own machine, run both the API and PostgreSQL there; Google remains the connected source.

## 6. Start Redis, migrate, and run

```bash
docker compose up -d redis
pnpm db:migrate
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173).

| Address | Purpose |
| --- | --- |
| `http://localhost:5173` | Web app |
| `http://localhost:3001/health` | API health endpoint |
| `http://localhost:3001/api` | REST API base |
| `127.0.0.1:6379` | Redis TCP endpoint |

The Vite dev server proxies `/api` to the backend. Keep both services on `localhost` rather than mixing `localhost` with `127.0.0.1`, because browser cookies are scoped to a hostname. API mutations require the session's CSRF token; the RTK Query client attaches it automatically.

The migration command is repeatable. It checks previously applied file checksums, takes a transaction-scoped advisory lock, and applies new SQL and migration records atomically. Never edit an already-applied migration in a database you intend to retain; add a new migration.

With `WORKER_ENABLED=true`, the API process also runs the BullMQ ingestion worker and daily action worker. Ingestion jobs make up to **four total attempts**, with exponential backoff starting at one second; failed terminal attempts set the item to `failed` with a safe reason. Re-running `/sync` retries failed current items without reprocessing successful unchanged revisions. Daily action rebuilding runs at **06:00 Asia/Kolkata** while the API and Redis are running; its retries use a two-second base delay. Setting `WORKER_ENABLED=false` stops those workers and the scheduler, so queued work needs another enabled API worker process.

## 7. Walk through the application

### Sign in and create the family

Click **Continue with Google** and use an account in your test-user list. Grant both read-only data permissions. Add your family members with their actual names, relation, optional date of birth, and aliases such as `Ramesh K.`, `K Ramesh`, and `रमेश`.

Dates appear as `DD/MM/YYYY`; JSON and PostgreSQL use ISO date strings internally. Aliases remain Unicode strings. Phase 2 matches extracted names to family members using normalization, Hindi transliteration, aliases, and fuzzy scores. Uncertain or ambiguous assignments stay unassigned and require review.

### Choose the Drive folder

Choose one folder the connected Google account can access. Preview and processing use supported files directly inside that folder:

- PDF: `application/pdf`
- JPG/JPEG: `image/jpeg`
- PNG: `image/png`
- DOCX: `application/vnd.openxmlformats-officedocument.wordprocessingml.document`

Nested folders are not scanned recursively. Google Docs, Sheets, and other native Workspace formats are outside this phase's file list. Original files stay in Drive; the preview stores their IDs, redacted titles, MIME types, modification dates, and links.

### Confirm the Gmail query

The default query groups the keywords before applying the time window:

```text
{renewal premium policy invoice "due date" report} newer_than:2y
```

You can edit the query and optionally select a label. The label and query both apply. For example, a query can also contain `label:"Family paperwork"`; use Gmail's search syntax. Gmail's API search has some differences from the Gmail interface, including alias expansion. [Gmail search and filtering](https://developers.google.com/workspace/gmail/api/guides/filtering)

Previewing a query is read-only. Saving the source and refreshing its preview inventories matching message metadata in CareDesk. The application does not store complete email bodies or attachments.

### Review source previews

Drive and Gmail return pages. The preview inventories one provider page at a time; use the additional-page controls when more results exist. A count reflects metadata currently inventoried, not necessarily every match in the provider. Gmail's result-size value is an estimate.

“Last loaded”/`last_synced_at` records the latest successfully persisted preview page, not completion of an exhaustive scan. Continuation tokens expire after an hour and become invalid after a different refresh or source edit; refresh from the first page to recover.

New items start as `pending`. Phase 2 transitions them through `processing` to `done`, `needs_review`, or `failed`. Refreshing a source deduplicates by `(user_id, source_type, external_id)`. Item responses include safe failure/review reasons, and the source link opens the original in Google.

Phase 2 previews preserve previously loaded extraction and correction records. A preview page does not establish that an unseen item was deleted. A completed `POST /api/sync` lists every page of the selected sources, then marks no-longer-matching items out of scope. Changing the selected folder or query also excludes the previous selection from active results while preserving its stored records until account deletion. Partial or failed inventory never establishes missing coverage.

Title redaction recognizes supported Aadhaar/PAN patterns and context-labelled policy numbers. It is a conservative format check: arbitrary opaque filenames and unrecognizable identifiers cannot be guaranteed to be detected. Processing also redacts extracted strings and supporting quotes before storage; references are stored as last-four suffixes.

### Sync and review

Click **Sync and process** on Sources. The page refreshes item statuses while jobs are pending. Use **Review** on a document to open its Google source, inspect parsed fields, select the person, and correct dates/amounts. The form accepts dates as DD/MM/YYYY, retains masked last-four references, and requires deliberate confirmation for a complete human review.

Unreviewed scans, failed items and incomplete source inventories suspend new missing-coverage conclusions. They do not mean that a family member has no insurance. Once all relevant items are processed or reviewed, the same deterministic engine produces gaps. Existing expiry/payment alerts can still be shown from verified records.

## 8. Pipeline and API

The pipeline inventories selected sources, queues only account/item/revision IDs, fetches and reads text in bounded memory, extracts explicit fields, assigns family members, stores short redacted chunks, and rebuilds links and actions. Redis uses append-only persistence in a named Docker volume. Requested revisions are also recorded in PostgreSQL; a startup/every-30-seconds recovery pass resumes unfinished dispatch. Terminal failures require a new sync. Stale jobs cannot overwrite newer source or correction revisions.

Stored email source text is a redacted excerpt of at most **1,500 characters**, plus sender, subject/title, date, extracted facts and short evidence quotes. Original files and full email bodies are not persisted. Pattern masking covers supported Aadhaar, PAN and contextual policy identifiers; names and other personal facts remain in structured records. No document, excerpt, query or alert data is sent to an AI provider.

### Endpoints

All paths below are under `/api`, require the signed-in cookie, and enforce account ownership. Mutations also require the CSRF token, attached by the web client.

| Route | Behavior |
| --- | --- |
| `POST /sync` | Full selected-source inventory; enqueue new, modified or failed revisions. Returns `discovered`, `enqueued`, `unchanged`, `jobs`, and `errors`. |
| `GET /items` | Source metadata, statuses and review/failure reasons; supports source type and paging. |
| `GET /actions` | Filters by member, kind, severity, status and language; returns a prioritized feed with evidence IDs and suggested next steps. |
| `PATCH /actions/:id` | Mark handled or snooze (default seven days, maximum thirty days). |
| `GET /family/:id/overview` | Documents grouped by type and coverage status; unresolved inventory/review is shown as unverified. |
| `GET /documents/:id` | Item metadata, structured record, assignment, source link, evidence, conflicts and correction version; ID is the item ID. |
| `PATCH /documents/:id/fields` | Correct fields or complete a manual record with `reviewed:true`; validates, reindexes keywords, relinks and rebuilds actions. |
| `GET /search/ask?q=...` | Keyword search returning literal matching excerpts and source links; `retrievalMode=lexical`, `answerMode=excerpts`. |
| `PATCH /users/me` | Set the existing `en`/`hi` language preference. |
| `DELETE /users/me` | Delete the account’s stored records and queued work; original Google files/messages remain. |

Actions use stable dedupe keys. Handled/snoozed decisions survive repeated syncs, expired snoozes reopen, and resolved alerts are excluded. New wording uses fixed English/Hindi templates with `translationStatus=template`. Legacy wording is hidden behind a neutral template until the next rebuild. The rule engine handles 45-day/7-day expiry urgency, overdue policies, payment notices without matching receipts, age-40+ health gaps, RC registration insurance/PUC gaps, and linked date/amount conflicts.

### Human corrections

`GET /documents/:id` returns an ETag such as `"0"`. The web review form always sends it in `If-Match`; direct API callers should also send this header to reject a stale read with 409. The header remains optional for API compatibility. Independently, the write path validates ownership, source scope/current revision and concurrent correction changes. A rejected stale save requires refreshing the document.

A patch contains only changed fields and, when deliberately confirmed, `reviewed:true`. The server records user-supplied date evidence, including optional `coverage_start_date`, and sets confidence for that human confirmation. Parser/read warnings can then clear, while missing required expiry dates, invalid date ordering and unresolved person assignment remain review conditions. Unprocessed stable failed/review items can receive an initial record; active jobs and stale/out-of-scope items cannot be overwritten.

Corrections remain available across source updates, but a changed source with earlier corrections receives `source_changed_after_manual_review`. It must be checked again before it supports verified results. Corrected search excerpts contain canonical corrected facts and an explicit correction label, avoiding old contradictory source prose.

### Keyword search

Search uses PostgreSQL full-text matching and literal supporting excerpts. It does not infer answers or interpret medical reports. No match returns **“I couldn't find that”**. The endpoint name `/search/ask` remains for compatibility, but broad conversational/semantic Q&A is not supported. Results carry their source/extraction/correction origin. Prefer explicit words such as `Star Health expiry` and use document metadata to narrow further.

## Configuration reference

| Variable | Meaning |
| --- | --- |
| `NODE_ENV` | development, test or production |
| `PORT` | API port, default 3001 |
| `WEB_ORIGIN`, `API_ORIGIN` | Browser/backend origins; localhost defaults |
| `DATABASE_URL` | Server-only PostgreSQL URI |
| `DATABASE_SSL_MODE` | verify-full; disable only for a loopback database |
| `DATABASE_SSL_CA` | Optional absolute path to the database root CA |
| `REDIS_URL` | Server-only Redis URI |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google web OAuth application credentials |
| `GOOGLE_REDIRECT_URI` | Exact registered callback URL |
| `JWT_SECRET` | Random signing secret, minimum 32 characters |
| `TOKEN_ENCRYPTION_KEY` | Base64-encoded 32-byte AES key; retain it during upgrades |
| `COOKIE_SECURE` | false only for local HTTP; true for HTTPS |
| `SESSION_TTL_SECONDS` | CareDesk session lifetime |
| `GOOGLE_DOWNLOAD_MAX_BYTES` | In-memory document download bound, default 20 MiB |
| `EXTRACT_MAX_INPUT_CHARS` | Text parser limit, default 40000; truncation requires review |
| `WORKER_ENABLED` | Start ingestion/daily workers, default true |
| `WORKER_CONCURRENCY` | Parallel ingestion jobs, default 2 |
| `SYNC_MAX_ITEMS_PER_SOURCE` | Complete-inventory limit, default 1000 |
| `PERSON_MATCH_THRESHOLD` | Minimum family-match score, default 0.82 |
| `PERSON_MATCH_MARGIN` | Required lead over another match, default 0.06 |
| `VITE_API_BASE_URL` | /api locally |

No database, Redis, Google secret, JWT secret or encryption key belongs in a `VITE_` variable. No AI credentials are required or consumed.

## Commands and verification

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm demo:phase2
pnpm eval:extraction
```

`pnpm demo:phase2` uses the real parser, actual PostgreSQL via PGlite, real NestJS HTTP/auth/CSRF/DTO validation and synthetic Google/queue adapters. It does not substitute expected extraction outputs. It checks automatic text parsing, manual scan completion, source linking, mismatches, gaps after review, prioritized actions, corrections, keyword evidence and tenant isolation. Unexpected outbound fetch requests fail the test. No live Google/Supabase/Redis credentials are needed for this synthetic run.

`pnpm eval:extraction` parses the synthetic fixture inputs locally and prints expected versus actual factual fields, review cases and accuracy. It never calls a paid service. `--report=PATH` saves JSON; the legacy `--mock` flag is accepted only as an alias for this same real local parser, not a different result generator. Model-generated response fixtures were removed. The measured exact-field result is **78/80 (97.5%)**: one Hindi spelling difference and one deliberately withheld previous-policy expiry remain visible as comparison failures, so the evaluator exits 1. The correct family assignment and later human review are tested separately. See `fixtures/README.md` and `docs/phase2-verification.md` for the full results and limits.

These eight synthetic examples are a regression benchmark, not an accuracy claim for arbitrary Indian paperwork. The rules recognize supported explicit labels and wording; unusual formats, ambiguous values and scans require human review. Live Google OAuth, your Supabase connection and Redis networking must be checked on your own configured installation.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Self-signed certificate chain | Set DATABASE_SSL_CA to your Supabase root CA; keep verify-full and remove URL SSL parameters. |
| Google redirect mismatch | Use exactly http://localhost:3001/api/auth/google/callback locally. |
| Reconnect requested | Sign in again; Testing-mode refresh tokens can expire. |
| Sync says Redis unavailable | Start Docker and run docker compose up -d redis. |
| Items remain pending | Confirm WORKER_ENABLED=true and inspect the API log for a safe failure reason. |
| Image or scan needs review | Open its source and fill/confirm the review form; no OCR/model fallback runs. |
| Gaps are unverified | Complete source inventory and review/fix pending, failed or uncertain documents. |
| Search finds nothing | Try explicit keywords; only eligible current verified records participate. |
| Review save returns 409 | Refresh the record; another edit or source revision superseded it. |
| Old provider-related startup behavior | Stop all old dev processes, install dependencies, and rebuild/start the updated folder. |

## Scope and assumptions

- This is Phase 2 with hosted AI removed; it does not add outbound messages, automatic Google polling, or a new action dashboard.
- Drive processes direct children of the selected folder. Gmail uses message text; attachments remain metadata.
- A file/message produces one structured record. Dates are explicit, never calculated from policy duration; uncertain fields stay null.
- Names are matched using aliases and deterministic normalization/transliteration. Unknown date of birth does not imply age 40+.
- Coverage gaps are deferred while unresolved documents may contain coverage. This conservatively trades faster gap alerts for fewer false missing-document claims.
- Renewal receipt matching retains the existing conservative cycle and future-payment checks. A receipt cannot invent a new policy expiry date.
- Scans/images require human entry. No trained models, embeddings, semantic Q&A or generated summaries are installed.
- The configured Google APIs, database and Redis remain dependencies. Local parsing means inside the API/worker host; hosting the API or database remotely still places data on those hosts.
