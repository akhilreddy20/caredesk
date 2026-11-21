# Upgrade CareDesk to the local-first privacy release

> Historical upgrade guide. Use the [current Supabase upgrade guide](supabase-upgrade.md) and [deployment guide](supabase-deployment.md). The current release has one rules extractor and no model options; optional-model configuration below is retired.

`CareDesk-local-first.zip` contains the complete source under `CareDesk/`, two update patch variants under `upgrade/`, and verification artifacts. `upgrade/CareDesk-local-first.patch` is based on the preceding model-free commit `d1f91d4b6e8226e6fa7cc93cc546f3a23777212c`. `upgrade/CareDesk-local-first-from-phase2.patch` targets the original Phase 2 source instead. Apply only the variant that passes its applicability check for your working folder.

This release adds local OCR/model options and a separately consented hybrid mode. Existing accounts start **Local-only on / Allow external AI off** after migration. It does not move a Supabase database to your computer automatically.

## 1. Preserve the existing installation

Stop `pnpm dev` with **Ctrl+C** before updating files or applying migrations. Keep your existing `.env`, Google OAuth credentials, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, database URL/TLS settings/CA certificate and PostgreSQL/Redis data volumes.

Do not overwrite a working `.env` with the new template. Existing encrypted refresh tokens depend on the existing encryption key. Take a normal database backup before schema changes. Migration `0004_local_first_privacy.sql` adds consent, approval and audit data; earlier migrations are unchanged.

## 2. Extract and apply

Save the ZIP in Downloads. Select the patch filename for the source you currently have:

| Existing source | `$patchName` |
| --- | --- |
| The later model-free release | `CareDesk-local-first.patch` |
| The original Phase 2 release with external models | `CareDesk-local-first-from-phase2.patch` |

Run this PowerShell block, adjusting the ZIP path if your browser saved another filename and `$patchName` for the chosen base:

```powershell
$downloadZip = Join-Path $env:USERPROFILE "Downloads\CareDesk-local-first.zip"
$updateRoot = Join-Path $env:USERPROFILE "Downloads\CareDesk-local-first"
$projectPath = "C:\Users\Akhil B\Downloads\CareDesk"
$patchName = "CareDesk-local-first.patch"

if (-not (Test-Path -LiteralPath $downloadZip -PathType Leaf)) {
    throw "Download not found: $downloadZip"
}
Expand-Archive -LiteralPath $downloadZip -DestinationPath $updateRoot -Force
Set-Location -LiteralPath $projectPath
$updatePatch = Join-Path $updateRoot "upgrade\$patchName"

if (-not (Test-Path -LiteralPath $updatePatch -PathType Leaf)) {
    throw "Update patch not found: $updatePatch"
}
git apply --check "$updatePatch"
if ($LASTEXITCODE -eq 0) {
    git apply "$updatePatch"
    if ($LASTEXITCODE -ne 0) { throw "Patch application failed. Read the Git error above." }
    Write-Host "Local-first privacy update applied."
} else {
    git apply --reverse --check "$updatePatch"
    if ($LASTEXITCODE -eq 0) {
        Write-Host "This exact update is already applied."
    } else {
        throw "Your source differs from this patch base. No update was applied. Try the other documented variant, use the separate-folder option, or merge local changes."
    }
}
```

The reverse check is read-only. If both checks fail for one variant, change `$patchName` to the other listed filename and rerun the block. If neither variant applies, do not force the patch, reset the repository or overwrite local changes. Use the complete-tree option below or merge your custom edits.

### Separate-folder option

The extracted `$updateRoot\CareDesk` is a complete source tree. Leave the old folder untouched, copy its `.env` into the new tree, and open the new folder in VS Code. Retain existing secrets and database settings. Copy a relatively referenced CA file too, or change its setting to an absolute path.

Run the install/migrate commands below from the new folder. This does not merge custom source changes. If both folders use the same database, the migration affects that shared database; keep the old server stopped.

## 3. Choose storage deliberately

### Keep existing Supabase

Retain `DATABASE_URL`, `DATABASE_SSL_MODE=verify-full` and `DATABASE_SSL_CA`. Settings will show remote storage and explain that records go there. The new `.env.example` does not change your current `.env`.

Do not switch SSL to `no-verify`. Use the correct CA and verified TLS. When PostgreSQL remains hosted, start only Redis:

```powershell
docker compose up -d redis
```

### Start a separate local database

Compose adds PostgreSQL 17 with historical pgvector support on `127.0.0.1:5432` and Redis on `127.0.0.1:6379`. For a new local installation:

```dotenv
LOCAL_POSTGRES_PASSWORD=caredesk-local-dev
DATABASE_URL=postgresql://caredesk:caredesk-local-dev@127.0.0.1:5432/caredesk
DATABASE_SSL_MODE=disable
DATABASE_SSL_CA=
REDIS_URL=redis://127.0.0.1:6379
```

Run `docker compose up -d`. This creates a separate local database volume; it neither copies nor deletes Supabase records. Moving existing data is a separate explicit export/restore operation. Keep old connection details/backups until such a move is performed and verified.

If changing the example password for a new database, change both password settings. Docker initialization variables do not reset credentials in existing volumes. Do not run `docker compose down -v` during an upgrade.

## 4. Merge privacy settings into the existing .env

```dotenv
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=false
HYBRID_CONFIDENCE_THRESHOLD=0.7

OCR_ENABLED=true
TESSERACT_PATH=tesseract
OCR_TIMEOUT_MS=30000
OCR_MAX_PAGES=10

LOCAL_MODEL_URL=http://127.0.0.1:11434
LOCAL_MODEL_NAME=qwen2.5:3b
LOCAL_MODEL_TIMEOUT_MS=60000

EXTERNAL_AI_API_KEY=
EXTERNAL_AI_MODEL=
EXTERNAL_AI_TIMEOUT_MS=30000
```

The server default `LOCAL_ONLY_MODE=false` permits account choice, not external access. Accounts still start Local-only on and external consent off. Set it to `true` if external AI must be prohibited for everyone.

Original Phase 2 `ANTHROPIC_API_KEY`/`VOYAGE_API_KEY` variables are not the new gateway configuration. There is no Voyage embedding integration. Keep the new external key/model empty for a local AI-processing setup.

## 5. Install Tesseract with English and Hindi

Use Windows installation instructions linked by the [official Tesseract documentation](https://tesseract-ocr.github.io/tessdoc/Installation.html), including **English (`eng`) and Hindi (`hin`)** data. Verify:

```powershell
tesseract --version
tesseract --list-langs
```

For an executable not on PATH, use its actual installation path:

```powershell
& "C:\Program Files\Tesseract-OCR\tesseract.exe" --list-langs
```

Then configure:

```dotenv
TESSERACT_PATH="C:/Program Files/Tesseract-OCR/tesseract.exe"
```

Both `eng` and `hin` must appear. See [official language-data guidance](https://tesseract-ocr.github.io/tessdoc/Data-Files.html) if one is absent. OCR runs locally through pipes, with no automatic language/model download.

You may start with `OCR_ENABLED=false` until Tesseract is installed. Text PDFs/DOCX/emails still parse; scans/photos then require manual entry. No cloud OCR fallback is used.

## 6. Optional local model

Keep `EXTRACTION_MODE=rules` if you do not want a language model. For the local strategy, install Ollama and a model using [official Windows setup](https://docs.ollama.com/windows). The configured default is `qwen2.5:3b`; otherwise use the actual installed local model name.

An explicit `ollama pull qwen2.5:3b` is a separate model-software download. CareDesk does not perform it or send documents during installation.

Quit any existing Ollama tray/server instance, then start a server that has cloud features disabled:

```powershell
$env:OLLAMA_NO_CLOUD = "1"
ollama serve
```

In another terminal:

```powershell
(Invoke-RestMethod "http://127.0.0.1:11434/api/status").cloud.disabled
```

This must return **True**. CareDesk refuses inference when cloud-disabled status cannot be verified or model metadata indicates a cloud model. Use a compatible Ollama version; do not bypass the check. See [official cloud-disable guidance](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud).

Set `EXTRACTION_MODE=local` and restart CareDesk. Only loopback HTTP endpoints are accepted. An unavailable local model yields a flagged local-rules fallback, never an external call.

## 7. Install, migrate and start

After patching and preserving configuration, with the selected database/Redis running:

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }

pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Migration failed; do not start the app yet." }

pnpm dev
```

Open [http://localhost:5173](http://localhost:5173), then **Privacy settings**. Check the configured mode, account switches, storage location and disclosures. Opening Settings or creating a local template does not send an external-AI request.

The first sync uses Google's Drive version/checksum metadata in the source fingerprint. Previously synced Drive files may therefore be processed once more after this upgrade. Earlier human corrections are retained, but newly extracted results need fresh confirmation; old document approvals and stale review forms cannot authorize a changed revision.

## 8. Use the new controls

- **Sources → Sync and process:** runs the configured strategy. Sender domains start untrusted; use exact allow-list entries or review individual messages.
- **Document → Review:** verify/correct fields against the Google original. Missing OCR or uncertain facts remain reviewable.
- **Document → Retry extraction:** explicitly retries after installing OCR, changing mode or granting approval, while retaining corrections and rejecting stale views.
- **Document → Prepare a draft:** creates a local English/Hindi renewal email, checklist or parent message. Copying sends no message.
- **Settings → Delete all my data:** confirms removal of CareDesk-owned data, including consent/audit records. Google originals remain.

For hybrid, configure `EXTRACTION_MODE=hybrid` and the external provider, then explicitly disable account Local-only, enable Allow external AI and approve one document/purpose. Approvals last at most 30 minutes and one attempt. Extraction and wording use separate purposes. Only complete low-confidence text can be redacted and sent; the server kill switch always overrides consent.

## 9. Verify

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm eval:caredesk --report=caredesk-evaluation.json
```

The evaluator compares actual rules/local/hybrid execution on synthetic fixtures. It forces external requests off even when keys exist. Hybrid measures the default consent-blocked path. Without a usable cloud-disabled local model, local metrics are **not measured**; fallback rules are not model accuracy. Add `--strict` to make unavailable modes or comparison differences fail.

See [the current verification results](privacy-refactor.md#verification-results) for recorded results and environment limitations.
