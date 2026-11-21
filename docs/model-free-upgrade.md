# Upgrade an existing CareDesk Phase 2 installation

> Historical release document. The current local-first privacy update adds optional OCR/local models and explicitly consented hybrid processing. Use [the current privacy report](privacy-refactor.md) and [local-first upgrade guide](local-first-upgrade.md).

This update removes Anthropic, Voyage, embeddings, vision, and generated answers. It adds local text extraction, fixed English/Hindi alert wording, keyword search, and a manual document review form. No replacement model or OCR engine is installed.

The delivery archive contains:

- `CareDesk/`: the complete updated source, without credentials or installed dependencies.
- `upgrade/CareDesk-no-models.patch`: the update against the delivered Phase 2 source at commit `2c9dd9f3137ea817b9a26f824231cd484a359cb7`.
- `verification/`: the actual test, build, extraction, and startup results for this update.

## 1. Stop the old server

In the terminal running `pnpm dev`, press **Ctrl+C**. Keep your existing `.env`, database CA certificate, Google credentials, `JWT_SECRET`, and `TOKEN_ENCRYPTION_KEY`. Do not generate a new encryption key during this upgrade; existing Google refresh tokens depend on the old key.

For an existing deployment, take a normal database backup before applying a schema migration. Migration `0003_model_free_processing.sql` removes the obsolete embedding vectors and their index. It preserves extracted facts, source references, text chunks, family members, manual corrections, and handled/snoozed action decisions. Do not run the old application against the upgraded schema.

## 2. Apply the supplied patch

Save `CareDesk-no-models.zip` in Downloads. These PowerShell commands use the exact existing project path from this conversation. Adjust only the ZIP path if the browser saved it with a different name.

```powershell
$downloadZip = Join-Path $env:USERPROFILE "Downloads\CareDesk-no-models.zip"
$updateRoot = Join-Path $env:USERPROFILE "Downloads\CareDesk-no-models"
$projectPath = "C:\Users\Akhil B\Downloads\CareDesk"

if (-not (Test-Path -LiteralPath $downloadZip -PathType Leaf)) {
    throw "Download not found: $downloadZip"
}
Expand-Archive -LiteralPath $downloadZip -DestinationPath $updateRoot -Force
Set-Location -LiteralPath $projectPath
$updatePatch = Join-Path $updateRoot "upgrade\CareDesk-no-models.patch"

if (-not (Test-Path -LiteralPath $updatePatch -PathType Leaf)) {
    throw "Update patch not found: $updatePatch"
}
git apply --check "$updatePatch"
if ($LASTEXITCODE -eq 0) {
    git apply "$updatePatch"
    if ($LASTEXITCODE -ne 0) {
        throw "Patch application failed; read the Git error above."
    }
    Write-Host "Model-free update applied."
} else {
    git apply --reverse --check "$updatePatch"
    if ($LASTEXITCODE -eq 0) {
        Write-Host "This exact update is already applied."
    } else {
        throw "The project differs from the supplied Phase 2 base. No update was applied. Use the separate-folder option in docs/model-free-upgrade.md or merge your local changes."
    }
}
```

A failed forward check followed by a successful reverse check means the update is already present. If both fail, do not use `--reject`, `--force`, or `git reset` to force it through.

## 3. Install, migrate, and start

Run these only after the update check succeeds or confirms the update is already applied:

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }

pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Migration failed; do not start the app yet." }

docker compose up -d redis
if ($LASTEXITCODE -ne 0) { throw "Redis did not start." }

pnpm dev
```

Use your existing Redis service instead of the Docker command if it is already managed elsewhere. Keep your working TLS/CA settings for Supabase. A certificate error is not fixed by this update; the README explains verified TLS configuration.

The old `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `VOYAGE_API_KEY`, `EMBEDDING_MODEL`, `LLM_MAX_INPUT_CHARS`, `LLM_TIMEOUT_MS`, and `SEARCH_MIN_SIMILARITY` entries can be deleted from your local `.env`. They are no longer read. `EXTRACT_MAX_INPUT_CHARS=40000` is the new optional parser limit and already has that default.

Open **http://localhost:5173**, sign in, and use **Sources → Sync and process**. Open **Review** on an uncertain item, check the original using its Google link, enter or correct fields, and deliberately confirm the review checkbox before saving.

## If the patch does not match your local project

The extracted `$updateRoot\CareDesk` directory is a complete runnable source tree. Use it as a separate project if you do not need to retain local source-code customizations:

1. Leave the old project folder untouched.
2. Copy the old project's `.env` into the new `CareDesk` source folder. Keep its existing secrets; do not paste them into chat.
3. If `DATABASE_SSL_CA` uses a relative path, copy that CA file to the corresponding new location or set an absolute path in the new `.env`.
4. Open the new source folder in VS Code, then run the install/migrate/start commands above from that folder.
5. Keep the old server stopped. Both folders may point to the same existing database.

This option preserves the old files but does not merge custom source changes. The database migration still affects the shared database.

## Expected behavior and limits

- Text PDFs, DOCX, and email text are parsed by local rules. They need explicit, supported labels; arbitrary layouts can require review.
- Images are listed and linked but not downloaded for automatic parsing. Image-only PDFs and partial scans require manual entry or review. There is no OCR or vision fallback.
- Unreviewed records cannot establish verified insurance coverage or create document-based links/actions. New missing-coverage conclusions wait while inventory is incomplete or records remain unresolved.
- Search returns literal keyword-matched excerpts with Google source links. It does not generate a conversational answer or perform semantic search.
- The action engine and English/Hindi alert templates continue to run without model credentials.
- Google is still used for source access. A hosted Supabase database still stores the extracted fields and bounded text chunks. Removing model providers does not make the application entirely offline.
- Existing fields/corrections are retained. Removing providers cannot retract content sent during earlier runs of the old version.

## Verification commands

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm eval:extraction
```

The current evaluator intentionally reports **78/80 exact factual fields (97.5%)** and exits with code **1** because two reference comparisons differ: a name is preserved in Hindi, and a previous-policy expiry is withheld from the current expiry field. It runs the real local parser; no expected response is substituted. This eight-fixture result is not an accuracy estimate for arbitrary real documents. See `docs/phase2-verification.md` for the complete verification record and limitations.
