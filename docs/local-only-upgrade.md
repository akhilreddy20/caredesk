# Upgrade CareDesk to strict local-only processing

> Historical upgrade guide. Supabase storage is supported by the current model-free release; do not follow this older guide's remote-to-local transfer requirement for the Supabase update. Use the [current Windows upgrade guide](supabase-upgrade.md) and [production deployment guide](supabase-deployment.md).

`CareDesk-local-only.zip` contains full source under `CareDesk/`, update patches under `upgrade/`, this guide as `UPDATE-WINDOWS.md`, and verification outputs. The main patch `CareDesk-local-only.patch` targets the previous local-first release, commit `769b8e1fa021599325d9c40138a384ddb0865738`. The optional `CareDesk-local-only-from-model-free.patch` targets the earlier model-free release (`d1f91d4b6e8226e6fa7cc93cc546f3a23777212c`), and `CareDesk-local-only-from-phase2.patch` targets the original Phase 2 source.

This release removes all LLM/model endpoints and external-AI options. It enforces rules extraction and loopback PostgreSQL/Redis. Keeping a remote Supabase URL active is no longer supported.

## 1. Preserve your installation

Stop `pnpm dev` with **Ctrl+C**. Preserve your existing `.env`, Google OAuth credentials, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, database records and PostgreSQL/Redis volumes. Keep a private backup of old remote connection/TLS details for an explicit data transfer.

**Do not copy the new `.env.example` over your existing `.env`, regenerate its encryption key, or remove data volumes.** Existing Google refresh tokens need the same encryption key after a database move. No original Google file/message is modified by this upgrade.

Migration `0005_local_correction_rules.sql` adds correction-rule tables and their audit. It revokes old external-AI permissions while retaining historical tables. Older extraction records without local-rules provenance are quarantined for fresh local processing: fields and manual corrections remain, but stale active alerts stop participating until trusted local rules rebuild them. Previously handled decisions remain in history. Retained manual corrections require fresh review after automatic reprocessing.

The additive `0006_mask_vehicle_identifiers.sql` migration masks historical full vehicle registrations in retained records. New processing stores only the last four in `vehicle_reg`; a server-generated, user-scoped HMAC fingerprint in `vehicle_match_key` supports linking and RC coverage checks. The full plate is handled only transiently while parsing the source. Two plates sharing the same last four are not treated as the same vehicle. Vehicle-related records need fresh local processing to establish the protected matching identity.

Original migrations `0001`–`0004` remain unchanged. Do not edit their checksums or delete the migration ledger to bypass an error.

## 2. Extract and apply

Save `CareDesk-local-only.zip` in Downloads, then run:

```powershell
$downloadZip = Join-Path $env:USERPROFILE "Downloads\CareDesk-local-only.zip"
$updateRoot = Join-Path $env:USERPROFILE "Downloads\CareDesk-local-only"
$projectPath = "C:\Users\Akhil B\Downloads\CareDesk"

if (-not (Test-Path -LiteralPath $downloadZip -PathType Leaf)) {
    throw "Download not found: $downloadZip"
}
Expand-Archive -LiteralPath $downloadZip -DestinationPath $updateRoot -Force -ErrorAction Stop
Set-Location -LiteralPath $projectPath -ErrorAction Stop

$updatePatch = $null
foreach ($patchName in @("CareDesk-local-only.patch", "CareDesk-local-only-from-model-free.patch", "CareDesk-local-only-from-phase2.patch")) {
    $candidate = Join-Path $updateRoot "upgrade\$patchName"
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    git apply --check "$candidate" 2>$null
    if ($LASTEXITCODE -eq 0) {
        $updatePatch = $candidate
        break
    }
}
if (-not $updatePatch) {
    throw "No patch matches this folder, or the update is already applied. Read the checks and separate-folder option below. No update was applied."
}
git apply "$updatePatch"
if ($LASTEXITCODE -ne 0) { throw "Patch application failed. Read the Git error above." }
Write-Host "Local-only update applied."
```

Only one patch is applied. If no forward check succeeds, inspect the relevant variant directly:

```powershell
$candidate = Join-Path $updateRoot "upgrade\CareDesk-local-only.patch"
git apply --check "$candidate"
git apply --reverse --check "$candidate"
```

A successful reverse **check** means that exact update is already present; it does not undo anything. If both checks fail, do not force the patch, reset the repository or overwrite custom changes.

### Separate-folder option

Open the extracted `$updateRoot\CareDesk` as a new VS Code folder and keep the old tree intact. Copy its `.env` into the new tree, preserving secrets, then merge the settings below. This option does not merge custom source edits. If both trees use the same database, migrations affect that database; keep the old server stopped.

## 3. Prepare local storage

### Existing loopback database

Keep its current URL, password and named volume. Verify that PostgreSQL and Redis are listening on `127.0.0.1`, `localhost` or `::1`. The default Compose services bind ports 5432 and 6379 to loopback.

Do not run `docker compose down -v`. Changing `LOCAL_POSTGRES_PASSWORD` does not alter a password already initialized inside an existing PostgreSQL volume.

### Existing Supabase or other remote database

The new app and migration runner reject remote database/Redis URLs. There are two explicit choices:

**Start a separate empty local database.** Your remote records remain untouched. Initialize the local database with migrations, sign in, define family/source settings and sync again. This does not import prior corrections, handled decisions or history.

**Transfer existing records first.** Perform a one-time database export/restore with PostgreSQL tooling outside the application. That operator operation necessarily contacts the old database; it is separate from CareDesk document processing. Do not delete the remote database while verifying the local copy.

For a retained-data transfer:

1. Stop the old API/workers so the snapshot remains stable.
2. Create a database backup using your existing verified-TLS connection. Use `pg_dump` custom format or a PostgreSQL administration tool's equivalent; keep passwords out of pasted commands/logs.
3. Include the CareDesk schema objects, all related table data and **`public.caredesk_schema_migrations`**. Preserve family/source/user IDs, encrypted refresh tokens, corrections and decisions. A dedicated CareDesk database can export its application `public` schema; a shared project needs a deliberate selection of CareDesk objects and their dependencies.
4. Restore into a **separate empty local PostgreSQL database** with compatible extensions and PostgreSQL version. Use a same/newer compatible server major version; the bundled image defaults to PostgreSQL 17, so check the old server version before choosing a target. Historical databases may require the `vector` extension in its original schema. Avoid importing managed Supabase auth/storage schemas or unrelated project data into CareDesk.
5. Review the archive contents with `pg_restore --list`; restore application objects without old role ownership/ACLs (`--no-owner --no-privileges`). Use `--exit-on-error` and stop if restoration fails. Do not use `--clean` against a database containing records you want to preserve.
6. Compare important table counts and sample family/source/correction records between the snapshot and local copy. Keep the original `TOKEN_ENCRYPTION_KEY` so the restored refresh tokens remain readable.
7. Only after the restore is verified, point this project's `.env` at the local copy and run `pnpm db:migrate`. The restored migration ledger lets the runner apply only new migrations.
8. Sign in/reconnect Google as needed and review the reprocessed local records before retiring any old installation.

See the official [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html) and [pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html) documentation. The release does not run a remote export, copy records, change database credentials or delete a remote copy automatically.

### New Compose database

For a new local database, use:

```dotenv
LOCAL_POSTGRES_PASSWORD=caredesk-local-dev
DATABASE_URL=postgresql://caredesk:caredesk-local-dev@127.0.0.1:5432/caredesk
DATABASE_SSL_MODE=disable
DATABASE_SSL_CA=
REDIS_URL=redis://127.0.0.1:6379
```

Start it with `docker compose up -d`. The example password and URL must agree; change both together for a new database if desired. The services use persistent named volumes. A port conflict requires choosing free local ports and updating the Compose mapping and connection URL consistently.

## 4. Merge supported settings

Preserve Google/session/encryption secrets. Set the required mode values and OCR/classification options:

```dotenv
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
CLASSIFICATION_CONFIDENCE_THRESHOLD=0.7
OCR_ENABLED=true
TESSERACT_PATH=tesseract
OCR_TIMEOUT_MS=30000
OCR_MAX_PAGES=10
```

Remove retired model-service variables from the working configuration. They are not supported settings and cannot enable a model. There is no opt-in, local-model or hybrid mode. Settings cannot disable local-only processing.

The frontend uses same-origin `/api`; remove the old `VITE_API_BASE_URL` setting. Keep the usual local addresses and registered callback:

```dotenv
WEB_ORIGIN=http://localhost:5173
API_ORIGIN=http://localhost:3001
GOOGLE_REDIRECT_URI=http://localhost:3001/api/auth/google/callback
```

## 5. Install Tesseract English and Hindi

Follow the Windows route linked by [Tesseract's official installation documentation](https://tesseract-ocr.github.io/tessdoc/Installation.html). Install the executable plus both `eng` and `hin` language data. Then verify:

```powershell
tesseract --version
tesseract --list-langs
```

If Tesseract is not on PATH, check the actual installation path:

```powershell
& "C:\Program Files\Tesseract-OCR\tesseract.exe" --list-langs
```

```dotenv
TESSERACT_PATH="C:/Program Files/Tesseract-OCR/tesseract.exe"
```

Both language names must appear. CareDesk performs grayscale, scaling, deskew and thresholding in memory before OCR, records confidence and source positions, and flags partial/unreliable reads. It does not download missing language files while processing documents.

You can set `OCR_ENABLED=false` while installing OCR. Text PDFs/DOCX/emails still work; scans/photos then require manual entry. An unreadable scan never triggers a cloud fallback.

## 6. Install, migrate and start

After the source/configuration update, with the selected local database and Redis running:

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
pnpm check:no-ai
if ($LASTEXITCODE -ne 0) { throw "Local-only dependency/source check failed." }
pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Migration failed. Resolve it before starting." }
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173), sign in and inspect **Privacy settings**. Local-only is enforced. No page opening or former permission can start a model request.

The one-time quarantine can cause old documents to be processed again. Connect/reconnect Google and use **Sync and process**. Review any retained manual corrections and uncertain new facts. Google-original links remain available for comparison.

### If the dependency check finds a retired SDK

An older installation can leave an unused AI SDK directory inside `node_modules/.pnpm`, even after the new lockfile no longer references it. The strict check also rejects those leftovers. With the development server stopped, rebuild only the generated dependency directories:

```powershell
foreach ($dependencyDir in @("node_modules", "apps\api\node_modules", "apps\web\node_modules", "packages\shared\node_modules")) {
    if (Test-Path -LiteralPath $dependencyDir) {
        Remove-Item -LiteralPath $dependencyDir -Recurse -Force -ErrorAction Stop
    }
}
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
pnpm check:no-ai
if ($LASTEXITCODE -ne 0) { throw "Read the reported source/dependency violation before continuing." }
```

Run these commands from the CareDesk project root. They rebuild dependencies from the checked-in lockfile; application source, `.env` and database volumes are outside these directories.

## 7. Review and teach a source label

1. Open a document's review page and compare the field with its original source/evidence.
2. Correct the value. To teach future documents, select the relevant field and literal source label, with position where available.
3. Save. The server verifies that the retained source uniquely supports the corrected value. It saves a reusable provider/sender label, not the value itself.
4. Process another document from the same provider/sender. Its new value is parsed from that label; contradictory candidates remain reviewable.
5. Open Settings to inspect/delete rules and view their lifecycle/application audit.

If supporting text was not retained, save a normal correction without learning. A manually entered guess cannot become an automatic extraction rule. Deleting a rule prevents future use; deleting the account also removes its rules and audit history.

## 8. Verify locally

```powershell
pnpm check:no-ai
pnpm typecheck
pnpm test
pnpm build
pnpm eval:extraction --report=extraction-evaluation.json
```

Evaluation reports actual per-field/type/person accuracy, review rate and failures. The five-correction experiment uses different documents for its held-out before/after scores. OCR results depend on installed language data and scan quality. See [the current report](local-only-refactor.md#verification-results) for recorded release results.

The runtime guard covers the supported Node network transports; it is not an OS firewall for arbitrary native executables. Install dependencies and OCR data before processing, keep Tesseract trusted, and apply host-level network controls when stronger isolation is required.
