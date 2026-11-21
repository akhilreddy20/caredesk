# CareDesk — Phase 1

CareDesk helps an adult manage their family's paperwork from another city. This phase establishes the account, family, and source connections needed for the later proactive action feed.

**Working flow:** sign in with Google → add Dad, Mom, and Self → choose a Drive folder → confirm a Gmail query/label → preview the matching file and email metadata.

Phase 1 has no OCR, extraction, embeddings, document matching, alerts, scheduled polling, notifications, or Q&A. Those database tables and NestJS module boundaries are ready for later phases. No Anthropic key is needed yet.

## Repository

| Path | Responsibility |
| --- | --- |
| `apps/web` | React, TypeScript, Vite, Tailwind, Redux Toolkit and RTK Query |
| `apps/api` | NestJS REST API, Google OAuth, family CRUD, source connections and preview |
| `packages/shared` | Shared domain types, DTO contracts, Zod schemas and formatting utilities |
| `supabase/migrations` | PostgreSQL schema, tenant constraints, RLS and pgvector index |
| `scripts/migrate.mjs` | Transactional SQL migrations with checksums and a database lock |
| `docs/architecture.md` | Module boundaries, API map, storage and security decisions |
| `docs/manual-verification.md` | End-to-end checklist using your own Google test account |
| `docs/verification.md` | Completed automated checks and outstanding live verification |
| `.env.example` | Complete local configuration template |
| `docker-compose.yml` | Local Redis service |

## 1. Prerequisites

- Node.js **22.12 or newer**.
- pnpm **11.25.0**, pinned by the root `packageManager` field. If pnpm is missing, run `npm install --global pnpm@11.25.0`.
- Docker with Compose for local Redis, or an existing Redis instance.
- A Supabase Postgres project with permission to install the `vector` extension and run migrations. PostgreSQL 15+ and pgvector 0.5.0+ are required.
- A Google Cloud project and a Google account with Gmail and Drive that you can add as a test user.

Open the repository root in VS Code. Every command below runs from that directory. The frontend and API are separate processes launched together by `pnpm dev`.

## 2. Install and create configuration

```bash
pnpm install
cp .env.example .env
pnpm secrets:generate
```

On Windows PowerShell, use `Copy-Item .env.example .env` in place of `cp` if needed. The secret generator provides the values for `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY`; copy them into `.env`. Keep `.env` local and never commit it.

The encryption key is exactly **32 random bytes encoded as base64**. It encrypts Google refresh tokens using AES-256-GCM. Keep it stable while the database contains encrypted tokens; replacing it requires users to reconnect their Google accounts. `JWT_SECRET` signs CareDesk session and OAuth-flow tokens.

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

The migrations enable pgvector and create an HNSW cosine index on `chunks.embedding`, with 1,024 dimensions. No embeddings are generated in this phase. [Supabase pgvector](https://supabase.com/docs/guides/database/extensions/pgvector) · [HNSW indexes](https://supabase.com/docs/guides/ai/vector-indexes/hnsw-indexes)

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

## 5. Start Redis, migrate, and run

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

## 6. Walk through the application

### Sign in and create the family

Click **Continue with Google** and use an account in your test-user list. Grant both read-only data permissions. Add your family members with their actual names, relation, optional date of birth, and aliases such as `Ramesh K.`, `K Ramesh`, and `रमेश`.

Dates appear as `DD/MM/YYYY`; JSON and PostgreSQL use ISO date strings internally. Aliases remain Unicode strings. Family assignments are manual in Phase 1.

### Choose the Drive folder

Choose one folder the connected Google account can access. Phase 1 previews supported files directly inside that folder:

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

Each item is `pending`, ready for a later processing phase. Refreshing a source deduplicates by `(user_id, source_type, external_id)`. Changing its folder or Gmail query replaces that source's saved preview so the old selection does not keep appearing. The source link opens the original in Google.

Refreshing from the first page starts a fresh loaded preview and removes prior pages from that source's saved inventory. Load additional pages again to extend it. This also removes items that have been deleted, moved out of the selected folder, or stopped matching the query. Later processing phases must replace this preview-only refresh strategy before retaining extraction results.

Title redaction recognizes supported Aadhaar/PAN patterns and context-labelled policy numbers. It is a conservative format check, not semantic extraction: arbitrary opaque filenames and unrecognizable identifiers cannot be guaranteed to be detected. Phase 1 does not read a scan to discover IDs inside it.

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
| `VITE_API_BASE_URL` | `/api` locally; the only frontend API configuration |

No database, Redis, Google secret, JWT secret, or encryption key belongs in a `VITE_` variable. Vite exposes those variables to browser code.

## Commands and validation

```bash
pnpm typecheck
pnpm test
pnpm build
```

The database tests execute the actual SQL migration with pgvector in PGlite. HTTP integration tests use the compiled NestJS application, its production middleware/validation/authentication, real signed sessions and real SQL; Google service responses and Redis readiness are isolated test substitutes. Tests cover family CRUD, source selection, inventory pagination, masking, ownership, CSRF and account deletion. They do not prove that a particular Google project, account, or live Supabase connection is correctly configured. Complete the [manual verification checklist](docs/manual-verification.md) for the real sign-in and source-preview definition of done.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `redirect_uri_mismatch` | Registered redirect URI and `GOOGLE_REDIRECT_URI` must match exactly |
| Google denies a test account | Confirm External/Testing mode, the exact test-user email, and enabled Drive/Gmail APIs |
| Google account belongs to an organization | Its administrator may block these restricted scopes even for a test user |
| Reconnect requested after several days | Testing refresh tokens expire after seven days; sign in again |
| Sign-in returns to a logged-out page | Use `localhost` consistently; local HTTP requires `COOKIE_SECURE=false` |
| DB connection times out | Check project state, password, network access, and IPv6 vs session-pooler connectivity |
| Database certificate is rejected | Configure the project's root CA; keep verification enabled |
| `vector` / `hnsw` unavailable | Enable pgvector with the migration and use a supported extension version |
| Empty Drive list | Check the selected folder, access rights, and the four supported MIME types |
| Empty Gmail list | Test the query in Gmail and check the chosen label; a label plus query can be very selective |
| API reports invalid configuration | Fill every required `.env` value; template placeholders are not working credentials |
| Port already in use | Stop the other process or update the relevant origins, port, Vite proxy and Google redirect together |

## Assumptions

1. One signed-in Google account owns one family profile. Members are rows associated with that owner; Phase 1 has no family sharing, invitations, or separate parent Google accounts.
2. Each owner selects one Drive folder and one Gmail query with an optional label. The selected folder contains the relevant supported files directly; recursive discovery is deferred.
3. Source refresh is manual and paginated in this phase. Redis/BullMQ infrastructure is available, but no extraction job is submitted and no automatic polling is scheduled.
4. “Raw preview” means source metadata and links, not original file bytes or full message bodies in the database or browser preview.
5. Extraction, chunk, link, action, and notification schemas are installed now but remain unused until their corresponding phase. INR/Indian-date conventions and English/Hindi support are shared foundations, not extraction claims.
6. `extractions.user_id` is the one deliberate addition to the requested table fields. It makes the requested `(user_id, expiry_date)` index possible and allows the database to enforce that an extraction's item and family member belong to the same account.
7. The NestJS server connects with a trusted database role. Every exposed query is owner-scoped; default-deny RLS and revoked browser-role privileges prevent direct Supabase client access. Production role hardening, deployment, and Google's production verification are separate work.
8. A real Google client, test account, Supabase database, and Redis instance must be configured to validate the live sign-in flow. No credentials or personal source data ship with this repository.
