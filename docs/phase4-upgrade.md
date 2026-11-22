# Phase 4 Windows upgrade: local triage, photo checks and evaluation

This package adds the behavior described in [the Phase 4 guide](phase4-local-intake.md). It retains the existing Supabase storage configuration and local OCR/rules policy. It does not contain WhatsApp webhook, camera/PWA ingestion, email-forwarding or chat-export adapters; the new photo page is a temporary quality check.

## 1. Apply the matching patch

Stop `pnpm dev` with **Ctrl+C**. Download **CareDesk-phase4.zip** into Downloads. Run this entire PowerShell block in one terminal. It finds duplicate download names such as `CareDesk-phase4 (1).zip`, extracts into a fresh directory, and checks each supported baseline before changing any project file.

```powershell
& {
    Set-Location -LiteralPath "C:\Users\Akhil B\Downloads\CareDesk" -ErrorAction Stop
    $downloads = Join-Path $env:USERPROFILE "Downloads"
    $downloadZip = Get-ChildItem -LiteralPath $downloads -File -Filter "CareDesk-phase4*.zip" -ErrorAction Stop |
        Where-Object { $_.Name -match '^CareDesk-phase4(?: \(\d+\))?\.zip$' } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $downloadZip) { throw "Download CareDesk-phase4.zip into Downloads first." }

    $updateRoot = Join-Path $downloads ("CareDesk-phase4-update-" + [guid]::NewGuid().ToString("N"))
    Expand-Archive -LiteralPath $downloadZip.FullName -DestinationPath $updateRoot -ErrorAction Stop
    Write-Host "Using downloaded ZIP: $($downloadZip.Name)"

    $patchNames = @(
        "CareDesk-phase4-from-phase3-compatible.patch",
        "CareDesk-phase4-from-phase3.patch",
        "CareDesk-phase4-from-supabase.patch",
        "CareDesk-phase4-from-earlier-supabase.patch"
    )
    $selectedPatch = $null
    $alreadyApplied = $false
    foreach ($patchName in $patchNames) {
        $candidate = Join-Path $updateRoot "upgrade\$patchName"
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            throw "The downloaded ZIP is incomplete: $patchName is missing."
        }
        git apply --check "$candidate" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $selectedPatch = $candidate
            break
        }
        git apply --reverse --check "$candidate" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $alreadyApplied = $true
            break
        }
    }
    if ($alreadyApplied) {
        Write-Host "SUCCESS: The Phase 4 update is already applied."
    }
    elseif ($selectedPatch) {
        git apply "$selectedPatch"
        if ($LASTEXITCODE -ne 0) { throw "Patch application failed. Keep the Git error above." }
        Write-Host "SUCCESS: Phase 4 update applied."
        Write-Host "Your existing .env, encryption key and old local-only upgrade guide were preserved."
    }
    else {
        foreach ($patchName in $patchNames) {
            Write-Host "Checking baseline: $patchName"
            $candidate = Join-Path $updateRoot "upgrade\$patchName"
            git apply --check "$candidate"
        }
        throw "Additional local differences need a merge. No patch was applied. Keep the Git errors above."
    }
}
```

The variants support the corrected Phase 3 compatibility release, the original Phase 3 release, the canonical Supabase release, and the earlier local-only plus Supabase combination that produced the three-file error. Each variant reaches the same application source. The previously preserved `docs/local-only-upgrade.md` is intentionally absent from every patch.

The installer does not force a patch, delete existing files to make a check pass, or skip runtime conflicts. A partially applied or additionally edited checkout may need a targeted merge. The ZIP also includes the complete source under `CareDesk/`, but copying it over an existing project is not the upgrade procedure.

## 2. Preserve configuration and run migrations

Keep the existing `DATABASE_URL`, verified TLS settings, Google credentials and `TOKEN_ENCRYPTION_KEY`. Do not generate replacement secrets for an existing installation. The root `.env` must keep:

```dotenv
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
OCR_ENABLED=true
TESSERACT_PATH=tesseract
OCR_TIMEOUT_MS=30000
OCR_MAX_PAGES=10
CLASSIFICATION_CONFIDENCE_THRESHOLD=0.7
```

`LOCAL_ONLY_MODE=true` means no AI services. The configured Supabase database is still allowed. No AI key or new dependency is needed for this patch. The existing lockfile and dependency versions are unchanged.

Phase 4 adds **no new database migration**. An upgrade from the earlier Supabase combination also includes the already released vehicle-privacy prerequisite `0006_mask_vehicle_identifiers.sql`; therefore run the migration command before startup on every supported baseline. Existing migration checksums are retained. If `0006` is already recorded, the runner reports that the database is up to date. See [the compatibility guide](phase3-templates-compatibility.md#what-the-missing-privacy-migration-does) for its masking/reprocessing behavior.

```powershell
& {
    Set-Location -LiteralPath "C:\Users\Akhil B\Downloads\CareDesk" -ErrorAction Stop
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
    pnpm check:no-ai
    if ($LASTEXITCODE -ne 0) { throw "The no-AI check failed. Keep the error above." }
    docker compose up -d redis
    if ($LASTEXITCODE -ne 0) { throw "Redis did not start." }
    pnpm db:migrate
    if ($LASTEXITCODE -ne 0) { throw "Migration failed. Keep the error above." }
    pnpm dev
}
```

If the terminal still supplies an old mode setting, remove just that process override with `Remove-Item Env:LOCAL_ONLY_MODE -ErrorAction SilentlyContinue` and `Remove-Item Env:EXTRACTION_MODE -ErrorAction SilentlyContinue`, then restart. Do not set `LOCAL_ONLY_MODE=false` to enable Supabase.

## 3. Check the three new surfaces

After signing in, open **Evaluation** (`/evaluation`), **Photo quality** (`/capture`) and **Settings** (`/settings`). In development they are under `http://localhost:5173`.

- Evaluation shows the bundled, measured synthetic report and its limitations. A missing, invalid or runtime-stale report is shown as unavailable, not as invented scores.
- Photo quality checks light, shadows, sharpness and resolution in the browser. **Check with local OCR** temporarily sends the selected photo to your CareDesk application server. It saves no document. A saved WhatsApp photo can be selected, but this does not connect a WhatsApp account.
- Settings shows **Processing: fully local**, the actual storage destination and the retained-data list. Supabase traffic is distinct from AI traffic.

Both `eng` and `hin` must appear in `tesseract --list-langs` for server OCR. If the executable is outside `PATH`, set its full local path in `TESSERACT_PATH`. See the existing [Windows OCR instructions](local-only-upgrade.md) for installation. The historical guide's loopback-only database restriction is superseded by the Supabase guide; its OCR installation instructions remain useful.

## 4. Rerun the measured demonstration

To rerun the demonstration, stop `pnpm dev` with **Ctrl+C** first: these commands rebuild the shared package and API. Then run them from the project root:

```powershell
pnpm eval:caredesk
if ($LASTEXITCODE -ne 0) { throw "Evaluation did not publish successfully. Check OCR setup and the reported findings." }
pnpm demo:correction
if ($LASTEXITCODE -ne 0) { throw "The correction demonstration failed. Keep the test output." }
pnpm dev
```

The evaluator deliberately does not load credentials from `.env`. If Tesseract is outside `PATH`, set `$env:TESSERACT_PATH` to its installed executable for this terminal; if needed, set `$env:TESSDATA_PREFIX` to the installed language-data directory. The benchmark always uses the installed English/Hindi data, never an automatic network download.

`pnpm eval:caredesk` writes the aggregate report to source and built API assets; refresh `/evaluation` afterward. It permits disclosed field mismatches while rejecting incomplete required OCR, processing failures or unexpected observed network attempts. `pnpm eval:extraction --strict` additionally fails on field mismatches. The correction demonstration uses synthetic records and an isolated test database; it does not change your Supabase account or send messages.

## Scope and verification

The [verification report](phase4-verification.md) states the exact measured scores, tests and limitations. The patch was validated against reconstructed release baselines; the Windows project folder and live Supabase database were not accessed. The local applicability check above is the final check against your actual files.

To connect the photo component to the missing WhatsApp, camera/PWA, forwarding or chat-export channels without guessing their behavior, supply those existing adapters or their concrete API specifications. All currently present Drive/Gmail intake continues through the local readers, OCR, rules, linking and actions pipeline.
