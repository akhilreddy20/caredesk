# CareDesk — Phase 2

CareDesk helps an adult manage their family's paperwork from another city. Phase 2 turns selected Drive files and Gmail messages into structured records, family assignments, cross-source links, coverage gaps, and a prioritized action feed through the REST API.

**Working flow:** sign in with Google → add Dad, Mom, and Self → choose a Drive folder and Gmail query/label → preview source metadata → call `POST /api/sync` → review records and `GET /api/actions`.

The frontend remains the Phase 1 sign-in, onboarding, and sources preview. Extraction, corrections, the action feed, family coverage, and cited Q&A are available through the Phase 2 API; an expanded action-feed UI is outside this phase. Action rules run after processing and daily. Google source inventory is started explicitly with `/sync`; outbound notifications and sending email are not implemented.

## Repository

| Path | Responsibility |
| --- | --- |
| `apps/web` | React, TypeScript, Vite, Tailwind, Redux Toolkit and RTK Query |
| `apps/api` | NestJS REST API, Google OAuth, source inventory, BullMQ workers, extraction, linking, actions and search |
| `packages/shared` | Shared domain types, DTO contracts, Zod schemas and formatting utilities |
| `supabase/migrations` | PostgreSQL schema, tenant constraints, RLS and pgvector index |
| `scripts/migrate.mjs` | Transactional SQL migrations with checksums and a database lock |
| `scripts/eval-extraction.mjs` | Expected-versus-actual extraction evaluation over synthetic fixtures |
| `fixtures` | Synthetic family, source files, expected fields and clearly separated scripted model replies |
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
- An Anthropic API key with access to the configured model and a separate Voyage AI API key for live Phase 2 processing. Both are optional for sign-in/source previews and mocked tests.

Open the repository root in VS Code. Every command below runs from that directory. The frontend and API are separate processes launched together by `pnpm dev`.

## 2. Install and create configuration

```bash
pnpm install
cp .env.example .env
pnpm secrets:generate
```

On Windows PowerShell, use `Copy-Item .env.example .env` in place of `cp` if needed. The secret generator provides the values for `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY`; copy them into `.env`. Keep `.env` local and never commit it.

The encryption key is exactly **32 random bytes encoded as base64**. It encrypts Google refresh tokens using AES-256-GCM. Keep it stable while the database contains encrypted tokens; replacing it requires users to reconnect their Google accounts. `JWT_SECRET` signs CareDesk session and OAuth-flow tokens.

### Upgrade an existing Phase 1 folder on Windows

Preserve your existing `.env`, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, Google credentials, database URL, and downloaded database CA certificate. Merge the new Phase 2 variables from `.env.example` into that existing `.env`. Copying the template over your working configuration would replace those values with placeholders.

After updating the project files and configuring the provider keys:

```powershell
Set-Location "C:\Users\Akhil B\Downloads\CareDesk"
pnpm install
docker compose up -d redis
pnpm db:migrate
pnpm dev
```

The existing `0001_caredesk_phase1.sql` stays unchanged. The migration runner applies the additive `0002_processing_actions.sql`, which adds processing revisions, review/failure fields, coverage assignments, link reasons/conflicts, searchable chunks, and bilingual action state. Keep the database and Redis data volumes when upgrading.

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

The migrations enable pgvector and create an HNSW cosine index on `chunks.embedding`, with 1,024 dimensions. Phase 2 stores Voyage embeddings in this index and adds PostgreSQL full-text search. [Supabase pgvector](https://supabase.com/docs/guides/database/extensions/pgvector) · [HNSW indexes](https://supabase.com/docs/guides/ai/vector-indexes/hnsw-indexes)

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

## 5. Configure extraction and embeddings

Create provider keys and add them to the root `.env`:

```dotenv
ANTHROPIC_API_KEY=YOUR_ANTHROPIC_KEY
ANTHROPIC_MODEL=claude-sonnet-4-6
VOYAGE_API_KEY=YOUR_VOYAGE_KEY
EMBEDDING_MODEL=voyage-3.5
WORKER_ENABLED=true
WORKER_CONCURRENCY=2
```

The Anthropic adapter uses structured JSON output through `output_config.format`, followed by local Zod validation and one retry for invalid output. Text PDFs use `pdf-parse`; DOCX uses `mammoth`; scans, image-based PDF pages, JPEGs and PNGs are sent as transient vision input. English/Hindi extraction shares the same validated schema. See [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [vision](https://platform.claude.com/docs/en/build-with-claude/vision), and [PDF support](https://platform.claude.com/docs/en/build-with-claude/pdf-support).

Anthropic does not provide an embedding model, so `VOYAGE_API_KEY` is a separate credential. CareDesk requests 1,024-dimensional embeddings from the configured Voyage model; `voyage-3.5` is the repository default. The embedding model name is saved with each chunk, and semantic retrieval uses matching model versions. Keep this setting stable for existing records; changing it requires re-embedding those records. See [Anthropic's embedding guidance](https://platform.claude.com/docs/en/build-with-claude/embeddings) and the [Voyage embedding API](https://docs.voyageai.com/reference/embeddings-api-1).

Sign-in and source previews can run with both keys blank. `POST /api/sync` returns an explicit `503` until both keys are configured; it also returns `503` when Redis is unavailable. A missing key never enables a simulated production provider. Extraction evaluation without `--mock` requires Anthropic; the full pipeline also requires Voyage.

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

## 8. Phase 2 pipeline and API

### Architecture and storage decisions

```mermaid
flowchart TD
    S["POST /sync: complete source inventory"] --> Q["BullMQ: item and revision IDs"]
    Q --> W["Read transient content and extract validated fields"]
    W --> R["Assign members, store short chunks and embeddings"]
    R --> L["Link sources and detect conflicts"]
    L --> A["Deterministic action rules and cached EN/HI wording"]
    D["Daily schedule and field corrections"] --> A
    R --> H["Hybrid retrieval and exact cited excerpts"]
```

`auth`, `users`, `family`, `sources`, `drive`, and `gmail` retain the account/source boundaries. `ingestion` inventories and processes item revisions; `extraction` owns the separate prompt and structured provider adapter; `linking` computes scored evidence relationships; `actions` decides which alerts exist; `documents` exposes records, corrections, and coverage; `search` answers from retrieved chunks. `common` provides database, queue, privacy, and embedding services. `notifications` remains a phase boundary.

Jobs contain only account/item/revision identifiers. Workers fetch originals into bounded memory, parse text or use vision, validate evidence, assign the family member, write records and short chunks, embed them, then rebuild links and actions. Drive changes use `modifiedTime`; Gmail uses `internalDate`. Stale jobs recheck the current revision and owner before persistence. Low confidence, missing expiry for an expiring document, ambiguous names, truncated input, and other uncertainty are exposed as review reasons.

Redis uses append-only persistence in a named Docker volume. A completed full inventory also records each requested revision in PostgreSQL. The worker checks unfinished requests on startup and every thirty seconds, using the same deterministic job IDs to recover a crash between saving the inventory and enqueueing it. Preview-only rows do not request extraction, and terminal failures require another explicit sync.

Stored email text is a redacted excerpt of at most **1,500 characters**, plus sender, subject/title, date, extracted facts, and short supporting quotes. Email source chunks come only from that excerpt. Original files, attachment bytes, and full email bodies are not stored. Retained document text is split into bounded short chunks. Drive/Gmail identifiers and links remain available for inspection. Anthropic receives bounded text or transient vision bytes; Voyage receives redacted short chunks and search queries. Both providers are external processors of those inputs.

Only a completed source inventory and terminal processing states allow missing-record rules and automatic action resolution. Unscanned sources, inventory errors, and pending/processing items keep those decisions deferred. Successfully processed facts can still produce concrete expiry or mismatch alerts during a partial sync.

### Call the API from the signed-in browser

All routes below use the `/api` prefix and the existing httpOnly session cookie. Mutations also require `X-CSRF-Token`. For local manual verification, open the developer console at `http://localhost:5173` after signing in:

```js
const csrf = decodeURIComponent(
  document.cookie.split('; ').find((value) => value.startsWith('caredesk_csrf='))?.split('=').slice(1).join('=') ?? ''
);
const syncResponse = await fetch('/api/sync', {
  method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': csrf }
});
console.log(syncResponse.status, await syncResponse.json());
```

`202 Accepted` means inventory and enqueueing completed; workers finish asynchronously. Inspect `errors` in the response and poll `GET /api/items` until items have terminal statuses. Then read the action feed:

```js
const response = await fetch('/api/actions?status=open&language=en&page=1&pageSize=25', { credentials: 'include' });
console.log(await response.json());
```

| Route | Behavior |
| --- | --- |
| `POST /sync` | Full inventory of selected sources; enqueue new/changed/failed revisions. Returns `discovered`, `enqueued`, `unchanged`, `jobs`, and `errors`. |
| `GET /items` | Active source metadata and processing status; `sourceType`, `page`, `pageSize` filters. |
| `GET /actions` | Filters `memberId`, `kind`, `severity`, `status`, `language`, `page`, `pageSize`; returns `{ actions, total, page, pageSize }`. |
| `PATCH /actions/:id` | `{ "status": "handled" }` or `{ "status": "snoozed", "snoozedUntil": "2026-12-01T09:00:00+05:30" }`; the timestamp must be in the future and within thirty days. Omit it for seven days. |
| `GET /family/:id/overview` | Documents grouped by type, per-registration coverage, and `active`, `expired`, `review`, or `missing` status. |
| `GET /documents/:id` | Uses the **item ID** from `/items`; returns item metadata, extraction, assignment, review reasons, scored links/conflicts, and `correctionVersion`. |
| `PATCH /documents/:id/fields` | Partial extraction fields, for example `{ "expiry_date": "2027-12-12" }`. Revalidates, re-embeds, relinks, and rebuilds actions. |
| `GET /search/ask?q=...` | Retrieved answer excerpts with `sources`, Google links, exact quotes, and chunk origins. |
| `PATCH /users/me` | Existing language preference: `{ "language": "en" }` or `{ "language": "hi" }`. |
| `DELETE /users/me` | Existing delete-all-data endpoint; deletes the account's records and queued work, then clears the session. Google originals remain in the connected account. |

Actions default to `status=open`, `page=1`, and `pageSize=25` (maximum 100). The order is critical, warn, info; then due date and stable ID. An action includes evidence item IDs, a suggested next step, both language variants, and `translationStatus`. Query `language=hi` for Hindi or use the saved language preference. Dates in JSON remain ISO; human wording uses Indian dates and rupee formatting.

Stable keys prevent duplicate actions on repeated syncs and preserve handled/snoozed choices when urgency rises. Expired snoozes reopen; obsolete facts set a separate `resolvedAt`. Resolved actions are excluded from the feed. English/Hindi wording is generated once per content fingerprint. If wording generation fails, deterministic bilingual text remains available with `translationStatus=pending` for later retry; rules never depend on the model deciding urgency.

### Corrections and cited search

`GET /documents/:id` returns a strong `ETag` such as `"0"`. A correction can send that value in `If-Match`; a stale correction version returns `409`, and malformed values return `400`. The header is optional, while the persistence layer still checks revisions during saving. Corrections are labelled as user-supplied evidence, retained across later reprocessing, and indexed with chunk origin `correction`. Original source links remain available. For corrected records, retrieval uses the corrected record rather than an old conflicting source excerpt.

Search combines pgvector cosine retrieval and PostgreSQL full-text matching. Returned answers are deliberately extractive: every citation must identify a retrieved chunk, every quote must be an exact substring, and the answer must equal those quoted passages. It returns **“I couldn't find that”** when no usable evidence exists or grounding checks fail. This avoids unsupported explanations, date arithmetic, or medical interpretation.

If embeddings are unavailable at query time, search uses lexical retrieval and returns `retrievalMode="lexical"` with `degradedReason="embedding_unavailable"`; the usual mode is `hybrid`. Anthropic is still needed to select grounded excerpts when results exist. Citation origins distinguish `source`, `extraction`, and `correction`, so a user correction is not presented as an independently verified original statement.

## Configuration reference

| Variable | Meaning |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | API port; local default `3001` |
| `WEB_ORIGIN` | Exact browser origin allowed by the API |
| `API_ORIGIN` | Backend origin used for local URLs and OAuth configuration |
| `DATABASE_URL` | Server-only PostgreSQL URI |
| `DATABASE_SSL_MODE` | `verify-full`, or `disable` only for localhost |
| `DATABASE_SSL_CA` | Optional absolute path to the database root CA certificate |
| `REDIS_URL` | Server-only Redis connection URI |
| `GOOGLE_CLIENT_ID` | Google web OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google web OAuth client secret; server only |
| `GOOGLE_REDIRECT_URI` | Exact OAuth callback URL registered with Google |
| `JWT_SECRET` | Random signing secret with at least 32 characters |
| `TOKEN_ENCRYPTION_KEY` | Base64-encoded 32-byte AES key |
| `COOKIE_SECURE` | `false` only for local HTTP; `true` for HTTPS |
| `SESSION_TTL_SECONDS` | CareDesk session lifetime, independent of Google's token lifetime |
| `GOOGLE_DOWNLOAD_MAX_BYTES` | Transient internal download size limit; default 20 MiB |
| `ANTHROPIC_API_KEY` | Server-only Anthropic key; required for live extraction and grounded answers |
| `ANTHROPIC_MODEL` | Structured-output and vision model; default `claude-sonnet-4-6` |
| `VOYAGE_API_KEY` | Separate server-only Voyage key; required for live ingestion embeddings |
| `EMBEDDING_MODEL` | Voyage model compatible with 1,024 dimensions; default `voyage-3.5` |
| `LLM_MAX_INPUT_CHARS` | Maximum extracted text sent to Anthropic; default `40000`, range `1500`–`100000`; truncation triggers review |
| `LLM_TIMEOUT_MS` | Timeout used for Anthropic and Voyage requests; default `60000`, range `1000`–`120000` |
| `WORKER_ENABLED` | Start ingestion/daily workers inside the API process; default `true`; test mode disables them |
| `WORKER_CONCURRENCY` | Simultaneous ingestion jobs per process; default `2`, range `1`–`8` |
| `SYNC_MAX_ITEMS_PER_SOURCE` | Complete-inventory limit; default `1000`, maximum `10000`; larger selections return an incomplete-source error |
| `PERSON_MATCH_THRESHOLD` | Minimum family matching score; default `0.82`, range `0.7`–`1` |
| `PERSON_MATCH_MARGIN` | Required score lead over the next candidate; default `0.06`, range `0`–`0.3` |
| `SEARCH_MIN_SIMILARITY` | Minimum semantic cosine similarity; default `0.35`, range `0`–`1`; full-text matches are considered separately |
| `VITE_API_BASE_URL` | `/api` locally; the only frontend API configuration |

No database, Redis, Google secret, provider key, JWT secret, or encryption key belongs in a `VITE_` variable. Vite exposes those variables to browser code.

## Commands and validation

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm demo:phase2
pnpm eval:extraction --mock
```

The database tests execute the actual migrations with pgvector in PGlite. HTTP integration tests use the compiled NestJS application, its production middleware/validation/authentication, real signed sessions, and real SQL. External Google/provider responses and queue execution are controlled test substitutes. Tests cover the existing Phase 1 flow, extraction schema and Indian dates, aliases, document readers, action rules, corrections, ownership, privacy, and grounded retrieval. They do not establish that a particular Google project, account, or live Supabase/provider connection is configured correctly. The [manual verification checklist](docs/manual-verification.md) still covers the real Phase 1 sign-in and source-preview flow.

### Reproduce the Phase 2 fixture demo

`pnpm demo:phase2` builds shared/API code and runs `test/phase2.e2e.test.ts` with verbose output. The test follows sync through the processing pipeline and database into the action API, using synthetic Google records, scripted LLM/embedding responses, and a deterministic queue substitute. Its output includes JSON fixture counts. It verifies family assignments, cross-source links, mismatches, coverage gaps, prioritized actions, and rerun behavior without adding data to your Google account or Supabase project. Redis networking and live provider quality require separate local verification.

### Extraction evaluation and honest accuracy reporting

The evaluator loads `/fixtures/manifest.json`, runs extraction, and prints expected versus actual values for each field. It measures exact JSON equality for ten factual fields per fixture: document type, person, provider, masked reference, amount, issue date, expiry date, due date, covered people, and vehicle registration. Summary, confidence, and evidence are displayed as diagnostics and must satisfy validation; they are not included in the accuracy denominator.

```bash
# Scripted contract check; no provider keys or live accounts required.
pnpm eval:extraction --mock --report=extraction-contract-report.json

# Actual Anthropic calls over synthetic fixtures; requires ANTHROPIC_API_KEY.
pnpm eval:extraction --report=extraction-live-report.json
```

Pass options directly after `pnpm eval:extraction`, as shown. An extra `--` is passed to this evaluator as an unsupported argument. Both root commands build the shared package and API first.

The checked-in eight-fixture scripted run produces **80/80 matching factual fields, 100% contract agreement, and no field failures**. This confirms schema validation, masking, retry/review handling, and evaluator wiring against scripted replies; it is **not measured model accuracy**. The blurry warranty intentionally remains `needs_review` with low-confidence/missing-expiry reasons, and `lab-mom-hi` intentionally returns invalid output once before a valid second reply. These are expected review/retry cases, not extraction-field failures.

**Live extraction accuracy is unmeasured until the live command is run with a working key.** With no Anthropic key, the evaluator exits with an explicit “not measured” message. Actual field mismatches and unavailable/invalid extraction cases appear in the failure list and produce a nonzero exit code. The optional report records mode, measured fields, expected/actual values, accuracy, review reasons, and failures.

The fixture set is small and synthetic. Text cases use their canonical text files for extraction evaluation; the end-to-end test separately exercises the PDF, DOCX, and email readers. Image fixtures can reach the real vision provider only in a live run. These checks do not estimate accuracy across arbitrary Indian documents, camera quality, handwriting, mixed-language layouts, long documents, unusual policy names, or ambiguous family names. Use broader consented, redacted evaluation data before making production accuracy claims.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `redirect_uri_mismatch` | Registered redirect URI and `GOOGLE_REDIRECT_URI` must match exactly |
| Google denies a test account | Confirm External/Testing mode, the exact test-user email, and enabled Drive/Gmail APIs |
| Google account belongs to an organization | Its administrator may block these restricted scopes even for a test user |
| Reconnect requested after several days | Testing refresh tokens expire after seven days; sign in again |
| Sign-in returns to a logged-out page | Use `localhost` consistently; local HTTP requires `COOKIE_SECURE=false` |
| DB connection times out | Check project state, password, network access, and IPv6 vs session-pooler connectivity |
| `self-signed certificate in certificate chain` | Download the project's database CA, set its absolute path in `DATABASE_SSL_CA`, and keep `DATABASE_SSL_MODE=verify-full`; URL `sslmode=no-verify` is deliberately rejected |
| `vector` / `hnsw` unavailable | Enable pgvector with the migration and use a supported extension version |
| Empty Drive list | Check the selected folder, access rights, and the four supported MIME types |
| Empty Gmail list | Test the query in Gmail and check the chosen label; a label plus query can be very selective |
| `/sync` returns `503` | Set both provider keys and start Redis; check the safe response message |
| Items stay `pending` | Confirm `WORKER_ENABLED=true`, Redis connectivity, and a running API worker; inspect `/sync` errors |
| Item is `failed` | Inspect its safe `failureReason`, correct provider access/readability, then rerun `/sync`; protected PDFs and image-only DOCX may need conversion |
| Item is `needs_review` | Inspect `reviewReasons`, original source, names/aliases, and extracted dates; apply validated field corrections where needed |
| No missing-coverage action appears yet | Complete all selected source inventories and processing; unscanned, errored, or pending work defers gaps |
| Search reports `retrievalMode=lexical` | Query embedding is unavailable; check `VOYAGE_API_KEY`, model, network, and the stored embedding model |
| Hindi wording has `translationStatus=pending` | Deterministic text is available; a later action rebuild retries the provider translation |
| API reports invalid configuration | Fill every required `.env` value; template placeholders are not working credentials |
| Port already in use | Stop the other process or update the relevant origins, port, Vite proxy and Google redirect together |

## Assumptions

1. One signed-in Google account owns one family profile. Sharing, invitations, and connecting separate parent accounts are outside this phase.
2. Each owner selects one Drive folder and one Gmail query with an optional label. Only directly contained supported Drive files and matching Gmail messages participate; nested folders and native Google Workspace file formats are outside the selection. “Not found” means absent from completed connected records, not proof that a person lacks insurance or has not paid.
3. Source sync is explicit. The daily 06:00 India-time job reevaluates stored assignments, links, and action rules; it does not poll Google for fresh documents. Keep the API worker and Redis running for daily work.
4. Expiring documents warn within 45 calendar days and become critical within seven days, including expiry today. A past expiry is overdue. Calendar comparisons use `Asia/Kolkata`.
5. Payment notices use a 45-day approaching window and remain actionable after their due date. A receipt must link to the same policy, have an explicit issue date in the same renewal cycle, and match known amount/currency to suppress payment due. When the notice states a due date (or otherwise an expiry date), the receipt must fall from ninety days before through thirty days after that explicit anchor. If the notice also states an issue date, payment cannot precede it. Without a due/expiry anchor, an explicit notice issue date permits receipts from that date through ninety days later. With no usable notice date or receipt issue date, the cycle is unproven; future-dated receipts never establish completed payment. These windows do not infer missing dates.
6. A receipt dated on or after an old expiry can suppress that overdue reminder; it does not invent a renewed expiry or establish current coverage. Clearly newer current policies for the same identifiable policy can supersede older records.
7. The health gap rule applies from age forty when a valid date of birth is known. Unknown age does not trigger that rule. Current, confident, reviewed policies and assigned family floater members count as coverage. Vehicle insurance/PUC gaps use normalized registrations and do not duplicate the overlapping “RC without insurance” rule.
8. A missing-record decision waits for complete selected-source inventory and terminal item processing. Failed or uncertain documents cannot establish verified coverage; their review/failure state remains visible. Linking is conservative when provider/reference/person/product matches are ambiguous.
9. The production pipeline stores extracted facts and bounded, redacted chunks, plus the maximum 1,500-character email excerpt and metadata. Raw preview means metadata and Google links. Scans may be sent transiently to Anthropic for vision; full files and full email bodies are not persisted. Pattern redaction cannot guarantee detection of every unknown identifier format.
10. An API correction is a user assertion. It survives later source reprocessing, is labelled in evidence and search, and triggers relinking/recomputation. Extractive Q&A provides cited record text, without medical interpretation or unsupported conclusions.
11. Anthropic handles extraction, bilingual wording, and grounded excerpt selection; Voyage separately produces 1,024-dimensional embeddings. Runtime provider errors remain explicit, and deterministic action wording can be used while translation is pending. Mock results are confined to tests/evaluation.
12. Additional owner, revision, inventory, assignment, correction, conflict, and translation columns support isolation and idempotent processing. `extractions.user_id` supports the requested owner/expiry index and same-owner foreign keys. `links.to_member_id` supports a lab report linked directly to a family member.
13. The NestJS server uses a trusted database role. API queries are owner-scoped; default-deny RLS and revoked browser-role privileges prevent direct Supabase client access. Google access stays read-only, with no email sending or external notifications. Production deployment and restricted-scope verification remain separate work.
14. Live sign-in requires your Google client/test account, Supabase connection, and Redis. Live processing additionally requires both provider keys. The shipped fixtures are synthetic; successful mocked checks do not establish live extraction accuracy or production readiness.
