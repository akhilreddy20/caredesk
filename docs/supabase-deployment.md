# Run CareDesk with Supabase

This release keeps extraction, OCR, classification, drafts and action wording on the **CareDesk application host**, with no LLM or external AI service. The selected Supabase PostgreSQL database receives the application's retained records over verified TLS. This guide describes a deployment to perform; no live server, domain, account or paid resource has been created by the source update.

**Supabase supplies the database. CareDesk still needs a continuously running web/API/worker host and Redis.** The production Compose file runs the application and private Redis on one Linux Docker host. A reverse proxy on that host provides public HTTPS.

## 1. Deployment layout and data flow

| Component | Location and behavior |
| --- | --- |
| Browser | Opens one HTTPS origin, such as `https://caredesk.example.com`; API requests use `/api` on that origin |
| CareDesk application | Node.js 22 container; Nest serves the built React assets and REST API; BullMQ workers run in this process |
| OCR and rules | Native Tesseract with English/Hindi language data, PDF/DOCX readers and local classification run inside the application container |
| PostgreSQL | Your selected Supabase project, reached through its exact configured host/port with certificate and hostname verification |
| Redis | Private `redis:6379` service on an internal Docker network; no published host port; persistent AOF volume |
| Google | OAuth, Drive and Gmail read-only requests for sign-in and explicitly requested sync |

Supabase stores account identity and encrypted refresh tokens, family data, source IDs/settings, masked metadata, structured fields, short evidence/chunks, correction rules/audit, links and actions. Original files are held transiently while processing, and full email bodies are not retained; email excerpts are capped at 1,500 characters. Sensitive references and registration display values use last-four suffixes. The application computes a server-owned, user-scoped vehicle fingerprint for matching.

The browser uses the Nest API; it does not need a Supabase anon, publishable or service-role key. `DATABASE_URL` contains a database login and remains server-side. `LOCAL_ONLY_MODE=true` is retained for configuration compatibility and means AI processing cannot be enabled; it does not claim that the selected database is on your laptop or application host.

## 2. Select the Supabase connection

Open your project's **Connect** panel and copy a complete connection string. Use the **database password**, not an API key. Percent-encode reserved characters in that password when it is part of the URL. Copy the actual host, username and project reference; do not infer them from a region name.

| Choice | Use for CareDesk | Connection detail |
| --- | --- | --- |
| Direct, port `5432` | Persistent application host with working connectivity to the direct endpoint; preferred for migrations when reachable | Usually `postgres` at `db.<project-ref>.supabase.co`; default direct connectivity needs IPv6 unless the project has direct IPv4 connectivity |
| Shared **Session pooler**, port `5432` | Persistent application host on an IPv4-only network, including many ordinary Docker hosts | Username includes the project reference; copy the pooler hostname from Connect |
| Transaction pooler, port `6543` | Not supported by this release | The application initializes connection-level PostgreSQL settings; use a direct or session connection |

Supabase describes direct connections for persistent backends and migration tools, and session pooling as the IPv4 alternative. Its [connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres) and [pooling guide](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits) explain the available endpoints. The application and migration runner accept the configured direct/session endpoint on port 5432; other remote PostgreSQL hosts are rejected.

Connection format examples only:

```dotenv
# Direct: replace every placeholder with the value from Connect.
DATABASE_URL=postgresql://postgres:URL_ENCODED_PASSWORD@db.PROJECT_REF.supabase.co:5432/postgres

# Session pooler: use this format instead when your host needs IPv4.
DATABASE_URL=postgresql://postgres.PROJECT_REF:URL_ENCODED_PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres
```

Keep only one active `DATABASE_URL`. If the application uses a session pooler, the supplied transactional migration runner can use that session connection too. A separately reachable direct connection is preferable for database administration and backup/restore. Changing the URL selects another database; it does not copy or delete records.

## 3. Configure verified database TLS

In Supabase **Database Settings → SSL Configuration**, download the project server root CA certificate. Store the downloaded certificate as `certs/supabase-ca.crt` beside the production Compose file. The extension is just the chosen local filename; the contents must be the trusted certificate downloaded for the project.

```dotenv
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA=/run/caredesk-certs/supabase-ca.crt
```

Compose mounts `./certs` read-only at `/run/caredesk-certs`. `DATABASE_SSL_CA` is a path visible **inside the application container**, not a Windows path. The certificate itself is public trust material and is excluded from the Docker build context. The database password stays in the private environment file.

When the endpoint's chain already verifies against Node's standard trusted roots, the CA setting can be empty. With a certificate-chain error, configure the correct project CA and verify the hostname. Keep `DATABASE_SSL_MODE=verify-full`: CareDesk rejects URL-level `sslmode`, `sslrootcert` and other competing SSL options, and remote TLS cannot be disabled. Do not use `sslmode=no-verify` or `NODE_TLS_REJECT_UNAUTHORIZED=0`.

Supabase's [SSL enforcement guide](https://supabase.com/docs/guides/platform/ssl-enforcement) distinguishes encryption from certificate/hostname verification and identifies the dashboard certificate download. Its [PSQL guide](https://supabase.com/docs/guides/database/psql) also demonstrates CA-verified session-pooler connections. Optionally enable the project's server-side SSL enforcement as a separate dashboard configuration.

## 4. Prepare a host and environment

Use a Linux host with Docker Engine and Docker Compose, continuous process execution, persistent volumes and enough memory for OCR rendering plus the configured worker concurrency. This package is a persistent Node service; a static-only site host or an invocation-only function cannot run its queue workers and daily scheduler continuously. The supplied image builds React/shared/API assets and installs native Tesseract with `eng` and `hin` during image creation.

Place the source checkout on that host. Keep its private environment file outside version control and preserve the existing `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` when moving an existing installation. The encryption key also protects stable vehicle matching identities; replacing it can make existing encrypted tokens unusable.

Linux host commands, from the repository root:

```bash
if [ ! -e .env.production ]; then
  cp .env.example .env.production
fi
chmod 600 .env.production
mkdir -p certs
```

Edit `.env.production` and apply the production overrides from the public `.env.example` template. Fill the Supabase URL, CA path, Google credentials, secrets and real domain. For example:

```dotenv
NODE_ENV=production
WEB_ORIGIN=https://caredesk.example.com
API_ORIGIN=https://caredesk.example.com
GOOGLE_REDIRECT_URI=https://caredesk.example.com/api/auth/google/callback
COOKIE_SECURE=true
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA=/run/caredesk-certs/supabase-ca.crt
REDIS_URL=redis://redis:6379
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
WORKER_ENABLED=true
TESSERACT_PATH=/usr/bin/tesseract
TESSDATA_PREFIX=
```

Replace the example domain in all three locations with the same real HTTPS origin, without a trailing path. Production requires secure cookies. The frontend is served at `/`; the API remains under `/api`. There is no public browser API-base URL or client-side database credential to build into the frontend.

For a **new** installation, generate `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` with `pnpm secrets:generate` from an installed source checkout. If Node/pnpm are only available inside Docker, the next section includes the equivalent one-off command after building. Never regenerate an existing installation's values as part of a routine deployment.

## 5. Build, migrate once, then start

These commands operate on the supplied production Compose file. Dependency/image installation can download packages; runtime document processing does not download models or language data.

```bash
docker compose --env-file .env.production -f docker-compose.production.yml config --quiet
docker compose --env-file .env.production -f docker-compose.production.yml build app
```

For new installations that still need secrets, run the following once, copy the generated values into `.env.production`, then proceed. Skip it when preserving existing values:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps app pnpm secrets:generate
```

Run migrations explicitly **once**, before starting the new application version:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps app pnpm db:migrate
```

The image includes the migration runner, its shared storage policy and immutable SQL migration files. It does not migrate automatically at startup or on every replica. The runner verifies recorded checksums and holds a transaction-level migration lock. If this command fails, resolve the reported configuration or SQL problem before starting the new application; do not drop tables or erase the migration ledger to bypass it.

After migration succeeds:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml up -d app redis
docker compose --env-file .env.production -f docker-compose.production.yml ps
curl --fail http://127.0.0.1:3001/api/health
```

Only the application port is published, bound to host loopback. Redis is reached as `redis:6379` over a private internal network and has no host port. Its named volume keeps queue state across container recreation. Do not remove that volume as a deployment step.

The image healthcheck is a separate Node process that requests only local `/api/health`. That endpoint returns 200 when its configured database and Redis are ready, and 503 when either is unavailable. This checks infrastructure readiness, not Google OAuth consent or a user's document permissions. Native OCR availability is separately checked with:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml exec app tesseract --list-langs
```

The list must include `eng` and `hin`. The configured application port inside Compose is 3001. If you customize it, update the container environment, port mapping and reverse proxy together.

## 6. Put HTTPS in front of the application

Point your public domain's DNS to the host and run a maintained HTTPS reverse proxy on that host. Keep port 3001 private; the public listener should be the proxy on port 443. Forward the entire site, including `/api` and `/api/auth/google/callback`, without stripping the `/api` prefix. Preserve cookies and the original host/origin; forward the HTTPS scheme through the usual proxy headers.

For a host-installed Caddy service, a minimal Caddyfile is:

```caddyfile
caredesk.example.com {
    reverse_proxy 127.0.0.1:3001
}
```

Substitute your real domain. Install and run the proxy as a persistent service according to the [official Caddy HTTPS guide](https://caddyserver.com/docs/quick-starts/https) and [reverse-proxy guide](https://caddyserver.com/docs/quick-starts/reverse-proxy). Caddy's public certificate flow requires correct public DNS and reachability on the relevant HTTP/HTTPS ports. Caddy certificate issuance occurs in the separate proxy service; it is outside the CareDesk Node process's transport guard.

With an existing Caddy system service and configuration at `/etc/caddy/Caddyfile`, validate the edited file before reloading that service:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
curl --fail https://caredesk.example.com/api/health
```

An existing Nginx or managed HTTPS ingress can serve the same role. This Compose file does not create DNS records, install a reverse proxy, open firewall ports or obtain certificates for you.

## 7. Configure Google for the deployed origin

Enable Google Drive API and Gmail API in your Google Cloud project. For a private demo, use an **External / Testing** audience and list each permitted test account. Configure a **Web application** OAuth client with:

- Authorized JavaScript origin: `https://caredesk.example.com`.
- Authorized redirect URI: `https://caredesk.example.com/api/auth/google/callback`.
- The same client ID/secret as the application's production environment.
- Existing identity scopes plus `drive.readonly` and `gmail.readonly`.

Use your actual domain; the redirect URI must match exactly, including scheme and path. The application does not require Drive write or Gmail send/modify access. See Google's [server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server).

**A reachable HTTPS demo is not a verified public OAuth launch.** Testing projects restrict access to listed test users, with a limit of 100, and these data-access authorizations/refresh tokens expire after seven days; users may need to reconnect. Google's [audience documentation](https://support.google.com/cloud/answer/15549945?hl=en) and [refresh-token documentation](https://developers.google.com/identity/protocols/oauth2#expiration) describe these limits.

Both [Drive read-only](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [Gmail read-only](https://developers.google.com/workspace/gmail/api/auth/scopes) are restricted scopes. A general public launch must follow Google's verification process unless an explicit exception applies. Server-side access/storage can require an approved security assessment. Review the [restricted-scope verification requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) before changing audience/publication status. No verification or assessment is claimed by this repository.

## 8. Confirm the live installation

Use the deployed HTTPS domain to sign in as an approved account, define or inspect the family, select a Drive folder/query and run a small sync. Confirm document links, masked fields, review states and actions, and inspect Settings for the actual storage disclosure. Native extraction stays on the application host; retained records go to the selected Supabase database.

The API process must stay running for jobs and the daily 06:00 Asia/Kolkata action rebuild. Google sync is explicitly requested by the user; this release does not add scheduled inbox polling. Start with one application container; a broader multi-host rollout needs deliberate queue, scheduler, database-pool and deployment coordination.

Keep database backups, the stable application secrets and the Redis volume through your normal operational process. Selecting Supabase does not automatically import a previous local database, restore backups or delete another copy. See the [upgrade guide](supabase-upgrade.md) for existing installations.

For an application update, stop the application process, build the new image, run its migration once, and start it again after the migration succeeds. Preserve the Redis volume and environment file. Source checks and fixture tests can be run from the full checkout; the lean runtime image deliberately contains only classifier training data, not the evaluation fixture collection.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Direct hostname times out / no route | Test the host's direct endpoint connectivity; use the dashboard's session pooler on port 5432 when IPv4 is needed. |
| Certificate-chain or hostname error | Use the trusted project CA and exact dashboard hostname; keep verification enabled. |
| Password authentication failed | Use the database password and correct direct/session username, with reserved password characters encoded in the URL. |
| Storage policy rejects the URL | Use an approved Supabase direct/session host on port 5432; remove competing SSL URL options; use the supplied private Redis address. |
| Health returns 503 | Confirm migration completed, Supabase is reachable and Redis is healthy; inspect application logs without publishing secrets. |
| Google `redirect_uri_mismatch` | Compare the three origin/callback environment values with the exact Google OAuth redirect URI. |
| Sign-in succeeds then returns to login | Check same-origin HTTPS, `COOKIE_SECURE=true`, proxy cookie handling and use of one consistent domain. |
| Test account cannot connect later | Testing authorization can expire after seven days; reconnect and check the test-user list. |
| OCR needs review | Check installed languages and document quality; source ambiguity still requires human review. |
| Existing data is absent | Confirm the selected project/database; changing a URL never migrates data. |

The Docker image recipe and Compose configuration are included for deployment. Building/running that image, contacting your actual Supabase project, public HTTPS and live Google login require your deployment environment and have not been performed by supplying these files.
