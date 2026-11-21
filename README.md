# CareDesk — local-first paperwork care

CareDesk helps an adult manage family paperwork from another city. The action rules remain the core: selected Google Drive files and Gmail messages become family records, links, mismatches, due-date reminders and coverage gaps. Uncertain facts stay under review.

**Default privacy:** `EXTRACTION_MODE=rules`; local OCR; local PostgreSQL and Redis for new installations; every account starts with **Local-only on** and **Allow external AI off**. No external model credential is required. Google access remains read-only and uses the network. Existing remote database settings are preserved when upgrading; this update does not move existing Supabase data.

**Working flow:** Google sign-in → family and source selection → **Sources / Sync and process** → review uncertain records → read the prioritized feed through `GET /api/actions`. The review page also prepares English/Hindi template drafts. **Privacy settings** shows the configured extractor, consent controls, storage locations, data disclosures and audit history.

The privacy refactor first inspected the preceding model-free implementation. It already had local field rules and alert templates, but no first-class inbox triage or renewal/checklist/parent-message draft service. This update adds those requested modules; it does not add message sending or an action dashboard.

## Repository and documentation

| Path | Responsibility |
| --- | --- |
| `apps/web` | React, TypeScript, Vite, Tailwind, RTK Query; onboarding, sources, document review and privacy settings |
| `apps/api` | NestJS REST, Google OAuth, BullMQ, extraction, privacy boundary, triage, drafts, linking, actions and search |
| `packages/shared` | Domain contracts, extraction/privacy Zod schemas, Indian date/amount utilities |
| `supabase/migrations` | Immutable, sequential SQL migrations; `0004_local_first_privacy.sql` adds consent and audit data |
| `fixtures` | Synthetic source documents, expected fields and independent expected issue signatures |
| `scripts/eval-caredesk.mjs` | Actual rules/local/hybrid comparison; no external provider requests |
| [`docs/privacy-refactor.md`](docs/privacy-refactor.md) | Detailed architecture, privacy guarantees and limits, evaluation definitions and current verification results |
| [`docs/local-first-upgrade.md`](docs/local-first-upgrade.md) | Windows upgrade instructions, OCR/local-model setup and database preservation |
| `.env.example` | Complete configuration for a new local installation |
| `docker-compose.yml` | Loopback-bound PostgreSQL with pgvector support and Redis, each with a persistent volume |

Earlier `docs/phase2-verification.md` and `docs/model-free-upgrade.md` are historical records for the prior release. Their counts and no-OCR/no-model behavior do not describe this update.

## 1. Prerequisites

- Node.js **22.12 or newer** and pnpm **11.25.0**. If needed: `npm install --global pnpm@11.25.0`.
- Docker with Compose for the supplied PostgreSQL/Redis services, or your own configured services.
- A Google Cloud project and an account you can add as an OAuth test user.
- For scans: **Tesseract installed locally with both `eng` and `hin` language data**. CareDesk never downloads OCR data automatically. Text PDF/DOCX/email processing works without OCR; unavailable OCR leaves a reviewable record.
- For optional `local` extraction: an already installed Ollama model on this host, with cloud features disabled. A GPU is not required by CareDesk; practical model performance depends on your machine.

Use the repository root for all commands. Existing installations should follow [the upgrade guide](docs/local-first-upgrade.md) instead of copying the example configuration over working secrets.

## 2. New local installation

```powershell
pnpm install --frozen-lockfile
if (Test-Path -LiteralPath .env) {
    throw "An .env already exists. Preserve it and follow docs/local-first-upgrade.md."
}
Copy-Item .env.example .env
pnpm secrets:generate
```

Copy the generated `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` into `.env`, then fill in the Google credentials from the next section. The encryption key must decode from base64 to exactly 32 bytes. Retain it while the database contains encrypted Google refresh tokens.

The new configuration uses:

```dotenv
LOCAL_POSTGRES_PASSWORD=caredesk-local-dev
DATABASE_URL=postgresql://caredesk:caredesk-local-dev@127.0.0.1:5432/caredesk
DATABASE_SSL_MODE=disable
REDIS_URL=redis://127.0.0.1:6379
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=false
OCR_ENABLED=true
```

The example database password is for a loopback-bound development service. If changing it for a new installation, change both `LOCAL_POSTGRES_PASSWORD` and the password in `DATABASE_URL`. Docker's initialization password does not reset an already-created database volume.

```powershell
docker compose up -d
pnpm db:migrate
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173). Vite proxies `/api` to the NestJS service on port 3001. Use `localhost` consistently for browser/API origins so cookies remain on the same hostname.

Compose uses `pgvector/pgvector:pg17` because historical migrations enable the extension. Runtime search is keyword-based and stores no embeddings. Ports 5432 and 6379 bind only to `127.0.0.1`; named volumes retain local data. Do not remove those volumes during an upgrade.

### Keeping an existing Supabase database

Keep the current `DATABASE_URL`, `DATABASE_SSL_MODE=verify-full` and absolute `DATABASE_SSL_CA` path. Start only Redis with `docker compose up -d redis` if PostgreSQL remains hosted. Settings will identify the database as remote. Switching the URL to a new local database does not copy data; local migration creates a separate empty schema.

For Supabase, use a direct connection or session pooler, percent-encode reserved characters in the database password, and use the explicit SSL settings rather than URL `sslmode` options. TLS may be disabled only for a loopback database. If certificate verification needs your project's CA, retain or configure its absolute path; do not replace verified TLS with `no-verify`. See [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres) and [SSL configuration](https://supabase.com/docs/guides/platform/ssl-enforcement).

## 3. Google sign-in and read-only sources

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

## 4. Local OCR for English and Hindi

Install Tesseract using the Windows instructions linked by the [official Tesseract documentation](https://tesseract-ocr.github.io/tessdoc/Installation.html). Install **English (`eng`) and Hindi (`hin`)** language data, then check:

```powershell
tesseract --version
tesseract --list-langs
```

Both `eng` and `hin` must appear. If the executable is not on PATH, set an absolute path in `.env`, for example:

```dotenv
TESSERACT_PATH="C:/Program Files/Tesseract-OCR/tesseract.exe"
OCR_ENABLED=true
OCR_TIMEOUT_MS=30000
OCR_MAX_PAGES=10
```

The API launches a bounded local worker. Tesseract receives image bytes through stdin and returns TSV through stdout using `eng+hin`. Scanned PDF pages are rendered in memory, then passed through the same OCR path. No original file or OCR temporary file is written by this pipeline. Missing languages/tools, low OCR confidence, oversized inputs and partial reads become review reasons. The application never downloads a model or language file to make a failed OCR attempt succeed.

See the [official command-line reference](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage) for `-l eng+hin`, and [official trained-data guidance](https://tesseract-ocr.github.io/tessdoc/Data-Files.html) if a language is missing.

## 5. Choose an extraction mode

The server setting `EXTRACTION_MODE` selects the implementation of the shared `Extractor` interface:

| Mode | Behavior | External AI |
| --- | --- | --- |
| `rules` (default) | Text readers/OCR, explicit labels, Indian date/amount parsers, deterministic assignment | No extraction request |
| `local` | Local text preparation, then a configured loopback Ollama model; strict schema and evidence validation | No external request or cloud fallback |
| `hybrid` | Rules first; low-confidence, complete text may be redacted and sent through the consent gateway | Requires all account/document/server gates below |

All strategies return the same structured fields, confidence and short supporting evidence. Dates remain explicit; issue, coverage-start, expiry and payment-due dates have separate meanings. Original-script names are matched using aliases, normalization, Hindi transliteration and fuzzy scoring. Confidence values are heuristics/model scores, not calibrated probabilities of correctness.

### Optional Ollama setup

Follow the [official Ollama Windows setup](https://docs.ollama.com/windows). Install a model separately, such as the default configured `qwen2.5:3b`; an explicit `ollama pull qwen2.5:3b` is a software/model download, not a CareDesk document-processing step. CareDesk never runs `pull` automatically.

Quit any existing tray/server instance, then start the local server with cloud access disabled:

```powershell
$env:OLLAMA_NO_CLOUD = "1"
ollama serve
```

In another terminal, verify:

```powershell
(Invoke-RestMethod "http://127.0.0.1:11434/api/status").cloud.disabled
```

The result must be **True**. CareDesk fails closed if that status cannot be verified. Use a compatible Ollama version; do not bypass the readiness check. See [Ollama's local-only guidance](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud).

Then configure and restart CareDesk:

```dotenv
EXTRACTION_MODE=local
LOCAL_MODEL_URL=http://127.0.0.1:11434
LOCAL_MODEL_NAME=qwen2.5:3b
LOCAL_MODEL_TIMEOUT_MS=60000
```

Only HTTP origins on `127.0.0.1`, `localhost` (normalized to loopback), or `::1` are accepted. Paths, credentials, redirects, environment proxies and remote/cloud models are rejected. The adapter checks cloud-disabled status and model metadata before sending document text. A missing or invalid local model leaves a flagged local-rules fallback; it never silently calls an external provider.

### Hybrid consent and the global kill switch

The default `LOCAL_ONLY_MODE=false` means the server permits users to manage their own choice; it does **not** enable external AI. Every new and existing account added by migration starts with `localOnly=true` and `allowExternalAi=false`.

An external extraction requires all of the following:

1. `EXTRACTION_MODE=hybrid`, with a rules result below `HYBRID_CONFIDENCE_THRESHOLD` (default 0.7) and complete readable input.
2. The server-wide `LOCAL_ONLY_MODE` is false.
3. An external provider key/model is configured through `EXTERNAL_AI_API_KEY` and `EXTERNAL_AI_MODEL`.
4. The user has turned **Local-only off** and deliberately turned **Allow external AI on**.
5. That user has approved this document's current source/correction revision for **extraction**.

An approval expires after **30 minutes** and permits one attempt for its stated purpose. Draft wording has a different purpose and cannot use an extraction approval. Changes to the source/corrections make earlier approvals stale; opting out revokes them. Consent is rechecked at dispatch, and failed external calls are never retried automatically.

Set `LOCAL_ONLY_MODE=true` to lock out external AI for everyone, regardless of account settings. Local OCR and the verified loopback model can still run. Account consent cannot override this server lock.

The only external provider adapter is the optional Anthropic gateway. It accepts an in-memory redactor product, not raw strings or client-supplied consent flags. The redactor replaces supported names, phones, emails, addresses and identifiers with randomized typed placeholders, then restores them locally. Mappings are never sent or persisted. Redaction reduces identifying detail but does not make medical/financial text anonymous; uncertain redaction stays local.

## 6. Review, triage, drafts and actions

Select a Drive folder and Gmail query in onboarding, then use **Sync and process**. Files directly inside the selected folder are processed; nested folders and Google-native Docs/Sheets are outside the current scope. Gmail processing uses message text and attachment metadata, not attachment contents. The default Gmail query is `{renewal premium policy invoice "due date" report} newer_than:2y`.

Triage uses keywords and an exact sender-domain allow-list only. The allow-list starts empty: unlisted/invalid Gmail senders require review. A sender match is a classification signal, not proof of email authenticity, coverage or payment. Add domains in Settings; subdomains require their own entries.

Open **Review** to check the original Google source, correct fields or complete missing information. Dates use DD/MM/YYYY and amounts accept Indian formatting. Human confirmation is deliberate. Unsupported text, unreadable scans, uncertain assignments and incomplete inventory defer unsupported coverage conclusions.

The review page can also prepare a **renewal email**, **checklist** or **parent message** in English/Hindi from local templates. Missing fields stay visibly unknown. Drafts are returned for review/copying; CareDesk does not save or send them as messages. Optional external wording polish is separately approved and redacted. Accepted polish is restricted to a finite set of authored wording variants, preserving all factual assertions and slots; it is not unrestricted rewriting.

Links and action rules remain deterministic: expiry warnings, overdue documents, payment notices without matching receipts, health-insurance gaps for known ages 40+, RC-linked motor/PUC gaps, and date/amount mismatches. English/Hindi alert text uses fixed templates. The action feed remains a REST feature; this update does not add a dashboard or outbound notifications.

## 7. API and storage

Routes below are under `/api`, authenticated by the signed-in httpOnly cookie. Mutations require the CSRF token, attached by the web client. Ownership is enforced on every record.

| Route | Purpose |
| --- | --- |
| `POST /sync` | Inventory selected sources and enqueue new/modified/failed records |
| `GET /items` | Source preview, status and review/failure reasons |
| `GET /documents/:id` | Structured record, current source/correction versions, evidence and Google link |
| `PATCH /documents/:id/fields` | Correct fields or confirm `reviewed:true`; the UI supplies `If-Match` |
| `POST /documents/:id/reprocess` | Explicit retry with current `contentVersion` and `correctionVersion` |
| `GET /documents/:id/drafts?kind=...&language=...` | Local template; kinds `renewal_email`, `checklist`, `parent_message` |
| `POST /documents/:id/drafts/polish` | Optional, separately approved wording request for the current revision |
| `GET/PATCH /privacy/settings` | Current configuration/disclosures and account consent/allow-list settings |
| `GET /privacy/documents/:id` | Current revision and recent document approvals |
| `POST /privacy/approvals` | One-time revision-bound permission for `extraction` or `draft_polish` |
| `DELETE /privacy/approvals/:id` | Revoke an approval |
| `GET /privacy/audit` | Recent provider, time, purpose, redacted-text hash/size and dispatch outcome |
| `GET /actions` | Prioritized feed; member/kind/severity/status/language filters |
| `PATCH /actions/:id` | Handle or snooze an action |
| `GET /family/:id/overview` | Grouped records and coverage status |
| `GET /search/ask?q=...` | Literal keyword excerpts and source links; no semantic embeddings or generated answers |
| `DELETE /users/me` | Remove account records, consent and audit data; original Google items remain |

CareDesk stores extracted fields, short evidence/search chunks, Google references, family information and processing metadata. Email storage is limited to sender, subject, date and a redacted excerpt of at most 1,500 characters. It does not persist original files, full email bodies, embeddings, redaction mappings or draft bodies. The audit stores only metadata, including the SHA-256 and UTF-8 byte count of redacted text—not the text itself.

The UI's **Local-only** switch governs external AI. Google OAuth/source requests still leave the host. A remotely configured PostgreSQL host receives stored records; remote Redis receives account/item/revision job IDs. Settings reports those actual locations instead of assuming that a database is local.

The queue runs inside the API process when `WORKER_ENABLED=true`. Jobs contain identifiers only and retry transient ingestion failures with bounded backoff. Durable PostgreSQL requests allow recovery after interrupted queue dispatch. The daily action rebuild runs at **06:00 Asia/Kolkata**; it does not automatically poll Google. Keep the API and Redis running for scheduled processing.

## 8. Configuration reference

`.env.example` is the complete template. Never put database credentials, Google secrets, JWT secrets, encryption keys or an external AI key in a `VITE_` variable.

| Settings | Meaning |
| --- | --- |
| `DATABASE_URL`, `DATABASE_SSL_MODE`, `DATABASE_SSL_CA` | Storage connection; verified TLS for remote Postgres |
| `LOCAL_POSTGRES_PASSWORD` | Docker initialization password for the new local database |
| `REDIS_URL` | Queue service connection |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Read-only Google OAuth setup |
| `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY` | Stable account/session encryption configuration |
| `EXTRACTION_MODE` | `rules`, `local` or `hybrid`; default `rules` |
| `LOCAL_ONLY_MODE` | Server-wide external-AI block; account defaults remain private even when false |
| `HYBRID_CONFIDENCE_THRESHOLD` | External fallback is considered only below this rules confidence |
| `OCR_ENABLED`, `TESSERACT_PATH`, `OCR_TIMEOUT_MS`, `OCR_MAX_PAGES` | Installed local OCR, default 30 seconds and 10 pages |
| `LOCAL_MODEL_URL`, `LOCAL_MODEL_NAME`, `LOCAL_MODEL_TIMEOUT_MS` | Loopback model, default 60-second deadline |
| `EXTERNAL_AI_API_KEY`, `EXTERNAL_AI_MODEL`, `EXTERNAL_AI_TIMEOUT_MS` | Optional external adapter; empty by default, consent still required |
| `GOOGLE_DOWNLOAD_MAX_BYTES` | Bounded transient downloads, default 20 MiB |
| `EXTRACT_MAX_INPUT_CHARS` | Parser text limit, default 40,000; truncation requires review |
| `WORKER_ENABLED`, `WORKER_CONCURRENCY` | Background workers, default enabled with concurrency 2 |
| `SYNC_MAX_ITEMS_PER_SOURCE` | Complete inventory bound, default 1,000 |
| `PERSON_MATCH_THRESHOLD`, `PERSON_MATCH_MARGIN` | Family matching thresholds, default 0.82 and 0.06 |
| `WEB_ORIGIN`, `API_ORIGIN`, `PORT`, `VITE_API_BASE_URL` | Local web/API addresses and proxy configuration |
| `NODE_ENV`, `COOKIE_SECURE`, `SESSION_TTL_SECONDS` | Environment/session policy; production requires HTTPS and secure cookies |

## 9. Verification and evaluation

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm eval:caredesk --report=caredesk-evaluation.json
```

`eval:caredesk` runs the actual reader/extractor/assignment/link/action rules over the eight synthetic fixtures. It prints a three-mode comparison of exact field accuracy, expected issues caught, false alarms and time per document. Use `--mode=rules`, `--mode=local` or `--mode=hybrid` for one row.

The evaluator always blocks external AI, even if keys exist in `.env`: hybrid measures its default consent-blocked rules path. A missing or cloud-enabled local model is reported as **not measured**, rather than presenting fallback rules as model accuracy. Review-deferred issues count as not yet caught, not as false alarms. The JSON report includes actual mode usage, fallbacks, review reasons and failures. `--strict` makes unavailable modes, comparison differences, missed issues or false alarms a nonzero result. Ordinary runs still exit nonzero for pipeline errors.

`pnpm eval:extraction` retains the narrower text-parser benchmark. `pnpm demo:phase2` exercises the compiled API and database with synthetic source/queue adapters and explicit reviews. These are separate measurements. See [the current verification section](docs/privacy-refactor.md#verification-results) for recorded results and environment limitations. The small fixture set does not establish accuracy or latency on arbitrary Indian paperwork.

## Troubleshooting and boundaries

| Symptom | Next step |
| --- | --- |
| OCR cannot run | Check `tesseract --list-langs` for both `eng` and `hin`, the executable path and local limits; manual review still works. |
| Local model unavailable | Start the installed model server with cloud disabled; check `/api/status`, endpoint origin and model name. No external fallback is used. |
| Hybrid remains local | Check configured mode, confidence/readability, global lock, account consent and a fresh purpose-specific document approval. |
| Gmail records need review | The sender allow-list starts empty; review the original or add the exact domain and explicitly retry. |
| Approval or save returns 409 | Reload the record; its source/correction revision or processing state changed. |
| Gaps remain unverified | Complete inventory and resolve uncertain/failed records before concluding that coverage is missing. |
| Supabase certificate error | Keep verified TLS and use the correct absolute CA path; remove conflicting URL SSL options. |
| Fields are not found by search | Use explicit keywords; only eligible current records participate, without semantic Q&A. |
| Data appears empty after changing DB URL | You selected a different database; this update does not migrate records between hosts. |

This release does not send renewal emails or parent messages, interpret medical findings, add automatic Google polling, or create a new action dashboard. Extraction remains one record per file/message. Unknown dates and ages are not guessed. Human review remains essential for unsupported layouts, uncertain OCR, ambiguous names and factual disagreements.
