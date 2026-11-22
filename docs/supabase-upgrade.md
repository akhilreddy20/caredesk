# Upgrade CareDesk for Supabase deployment

`CareDesk-supabase.zip` contains complete source in `CareDesk/` and `upgrade/CareDesk-supabase.patch`. The patch targets the strict local-only source at commit `f863c31`; it restores **Supabase as an explicitly selected storage destination**, keeps the only extractor as `LocalRulesExtractor`, and adds a production web/API/worker container. No LLM SDK, model endpoint, external AI option or AI key is added.

Supabase provides PostgreSQL. The app still needs a running Node host, native OCR and Redis. The new [deployment guide](supabase-deployment.md) explains the supplied Docker image, private Redis, HTTPS proxy and Google callback. These files have not deployed a live app.

## 1. Preserve the current installation

Stop the running development/API process before replacing its code. Keep your existing `.env`, Google OAuth credentials, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, database records and Redis volume. Existing encrypted refresh tokens and stable vehicle matching fingerprints need the same encryption key. Keep `.env.production` if you already have one; templates are examples, not replacements for secrets.

This upgrade changes connection policy and packaging. It does not automatically export, import or delete database records. The immutable migrations remain in the package; the runner applies only files not present in the existing checksum ledger. Earlier migration 0005 quarantines records without current local-rules provenance, and migration 0006 masks historical registrations and marks affected records for fresh processing if they have not yet been applied.

## 2. Extract and check the patch on Windows

Save the ZIP in Downloads. In PowerShell:

```powershell
Set-Location "C:\Users\Akhil B\Downloads\CareDesk"
$downloadZip = Join-Path $env:USERPROFILE "Downloads\CareDesk-supabase.zip"
$updateRoot = Join-Path $env:USERPROFILE "Downloads\CareDesk-supabase"
if (-not (Test-Path -LiteralPath $downloadZip -PathType Leaf)) {
    throw "Download the ZIP first; it was not found at $downloadZip"
}
if (Test-Path -LiteralPath $updateRoot) {
    throw "The extraction folder already exists. Keep it intact and choose a new empty extraction path."
}
Expand-Archive -LiteralPath $downloadZip -DestinationPath $updateRoot
$patchPath = Join-Path $updateRoot "upgrade\CareDesk-supabase.patch"
if (-not (Test-Path -LiteralPath $patchPath -PathType Leaf)) {
    throw "Patch not found at $patchPath. Inspect the extracted folder before proceeding."
}
git status --short
git apply --check "$patchPath"
if ($LASTEXITCODE -eq 0) {
    git apply "$patchPath"
    if ($LASTEXITCODE -ne 0) { throw "Patch application failed. Read the Git error above." }
    Write-Host "Supabase deployment update applied."
} else {
    git apply --reverse --check "$patchPath"
    if ($LASTEXITCODE -eq 0) {
        Write-Host "This patch is already applied; continue with configuration."
    } else {
        throw "The source differs from the patch baseline. No patch was applied. Merge the reported files or use the separate full-source folder."
    }
}
```

An `already exists`/`patch does not apply` result does not justify forcing the patch. It can indicate an already applied update or locally changed files. The checks above distinguish a complete already applied patch from a baseline mismatch without overwriting source changes.

For a separate-source installation, open `$updateRoot\CareDesk` in VS Code, retain the original folder and copy its `.env` into the new source only when that destination has no environment file. Merge settings as described below. This option does not merge your custom source edits.

## 3. Keep or select the Supabase database deliberately

### You already have the CareDesk data in Supabase

Keep using that project/database. Copy its current **Connect → Session pooler** URL on port 5432, or its direct port 5432 URL if reachable from your application host. Keep the existing database password and use the corresponding username/host. Do not replace a populated database with an empty project just to change hosting.

Set `DATABASE_SSL_MODE=verify-full`. Download the project root CA from **Database Settings → SSL Configuration** and save it as `certs\supabase-ca.crt` in the source folder. In a Windows `.env`, use a forward-slash path:

```dotenv
DATABASE_SSL_CA=certs/supabase-ca.crt
```

The [Supabase connection documentation](https://supabase.com/docs/guides/database/connecting-to-postgres) explains direct versus session connectivity, and the [TLS guide](https://supabase.com/docs/guides/platform/ssl-enforcement) describes the certificate. Remove `sslmode`, `sslrootcert` and other SSL parameters from the URL: CareDesk uses the explicit environment settings. A self-signed-chain error is resolved by trusting the correct project CA, not by disabling certificate checks.

### The latest data is in a local database

Choose explicitly between starting an empty Supabase installation and transferring that existing data. A new URL alone does neither. For a transfer, stop writers, take a PostgreSQL backup, restore the CareDesk objects/data into an appropriate separate target, and include `public.caredesk_schema_migrations`, existing IDs, family/source records, corrections and action history. Preserve `TOKEN_ENCRYPTION_KEY` on the new application host.

Check PostgreSQL versions, extension schemas, ownership/role compatibility and the target's existing objects before a restore. Do not overwrite a populated project or import unrelated Supabase-managed schemas. Verify the restored records and migration ledger before pointing the application at the target. Supabase's [database import guide](https://supabase.com/docs/guides/database/import-data) and PostgreSQL's [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html) / [pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html) documentation cover the underlying tools. The package does not perform a transfer automatically.

### You are starting with an empty Supabase database

Use a project/database selected for CareDesk and run the supplied migrations after configuring verified TLS. Keep all migration files and their checksums unchanged. If tables were manually created without the migration ledger, resolve that schema history before rerunning creation statements; do not delete tables to silence the error.

## 4. First verify from your Windows development folder

Keep development origins and cookies separate from production values:

```dotenv
NODE_ENV=development
WEB_ORIGIN=http://localhost:5173
API_ORIGIN=http://localhost:3001
GOOGLE_REDIRECT_URI=http://localhost:3001/api/auth/google/callback
COOKIE_SECURE=false
DATABASE_URL=YOUR_COMPLETE_SUPABASE_DIRECT_OR_SESSION_URL
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA=certs/supabase-ca.crt
REDIS_URL=redis://127.0.0.1:6379
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
```

The `DATABASE_URL` line above is a placeholder; paste the actual database URL into your private file. Keep existing application secrets. Native development still needs Tesseract with both `eng` and `hin`; the production Docker image supplies them independently.

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
docker compose up -d redis
if ($LASTEXITCODE -ne 0) { throw "Redis did not start." }
pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Migration failed. Keep the existing data and resolve the reported error." }
pnpm dev
```

This starts only the development Redis container; it does not start a second PostgreSQL database. Open `http://localhost:5173`, sign in, and inspect the existing family/source records before syncing. A local development server is not a public deployment.

## 5. Deploy the application host

On the chosen Linux Docker host, copy `.env.example` to a **private** `.env.production` and apply the production overrides documented at the end of the template. Copy the stable secrets and selected database configuration, then set the production domain, secure cookies and exact HTTPS Google callback. The CA path changes to `/run/caredesk-certs/supabase-ca.crt` inside the container; put the certificate in the host's `certs` directory. Use `/usr/bin/tesseract` and the image's installed language data rather than a Windows host path.

Follow [the deployment procedure](supabase-deployment.md#5-build-migrate-once-then-start) to build, run migrations once and start app/Redis. Configure an HTTPS reverse proxy and Google OAuth redirect for the new domain. Nest serves the built frontend and `/api` from one origin; BullMQ workers continue inside that same running API container.

Keep Google **Testing** for a private demo with listed test accounts. A public HTTPS address does not complete Google's restricted-scope verification. See [the Google deployment section](supabase-deployment.md#7-configure-google-for-the-deployed-origin) for the seven-day Testing authorization behavior and public-launch requirements.

## 6. What remains unchanged

The only extraction implementation is `LocalRulesExtractor`. Rules, native OCR, person matching, source linking, actions, template drafts and keyword search remain on the application host. External AI is blocked, and there is no AI consent switch or model key. Identifier masking, review requirements, correction learning and account deletion remain in place.

Supabase now receives the retained application records because you selected hosted storage. Redis is loopback during local development and private within the supplied production Docker network. Settings must disclose the actual chosen storage destination; the previous release's blanket claim that all storage is local no longer applies.

The [strict local-only report](local-only-refactor.md) records the earlier implementation's tests and synthetic extraction measurements. Its former remote-storage prohibition is historical. Use this guide and the Supabase deployment guide for current connection and hosting instructions.
