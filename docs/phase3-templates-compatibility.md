# Phase 3 compatibility update for the earlier Supabase installation

Use this guide if the original Phase 3 patch reports exactly these errors:

```text
error: apps/api/src/common/vehicle.test.ts: No such file or directory
error: patch failed: apps/api/src/drafts/draft-templates.ts:1
error: apps/api/src/drafts/draft-templates.ts: patch does not apply
error: patch failed: packages/shared/src/index.ts:5
error: packages/shared/src/index.ts: patch does not apply
```

The ZIP was found correctly. The original patch was built for a later source baseline than this installation. The failed check made no changes.

The errors were reproduced by applying the Supabase update to earlier local-only release `454c692a40103a6533b0590f297ebf051bf24bd6`, preserving `docs/local-only-upgrade.md` as in the previous Windows instructions. That combination lacks the subsequent vehicle-identifier privacy update. The original Phase 3 patch assumed that prerequisite was present.

The compatibility package includes both the missing prerequisite and the Phase 3 templates. Apply this combined patch once; do not apply the original Phase 3 patch afterward. It preserves `.env`, your encryption key, Supabase connection and the old upgrade guide. Existing migrations `0001`–`0005`, dependency versions and the lockfile remain unchanged.

## 1. Download and apply the compatible package

Stop the running development command with **Ctrl+C**, if it is running. Download **CareDesk-phase3-compatible.zip** into Downloads. The earlier `CareDesk-phase3-templates.zip` is a different package.

Run this entire block in PowerShell:

```powershell
& {
    Set-Location -LiteralPath "C:\Users\Akhil B\Downloads\CareDesk" -ErrorAction Stop
    $downloads = Join-Path $env:USERPROFILE "Downloads"

    $downloadZip = Get-ChildItem -LiteralPath $downloads -File -Filter "CareDesk-phase3-compatible*.zip" -ErrorAction Stop |
        Where-Object { $_.Name -match '^CareDesk-phase3-compatible(?: \(\d+\))?\.zip$' } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1

    if (-not $downloadZip) {
        throw "Download the new CareDesk-phase3-compatible.zip into Downloads first."
    }

    $folderName = "CareDesk-phase3-compatible-update-" + [guid]::NewGuid().ToString("N")
    $updateRoot = Join-Path $downloads $folderName
    Expand-Archive -LiteralPath $downloadZip.FullName -DestinationPath $updateRoot -ErrorAction Stop
    $updatePatch = Join-Path $updateRoot "upgrade\CareDesk-phase3-compatible.patch"

    if (-not (Test-Path -LiteralPath $updatePatch -PathType Leaf)) {
        throw "The selected ZIP does not contain upgrade\CareDesk-phase3-compatible.patch."
    }

    Write-Host "Using downloaded ZIP: $($downloadZip.Name)"
    git apply --check "$updatePatch" 2>$null

    if ($LASTEXITCODE -eq 0) {
        git apply "$updatePatch"
        if ($LASTEXITCODE -ne 0) {
            throw "Patch application failed. Keep the Git error above."
        }
        Write-Host "SUCCESS: Compatible Phase 3 update applied."
    }
    else {
        git apply --reverse --check "$updatePatch" 2>$null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "SUCCESS: The compatible Phase 3 update is already applied."
        }
        else {
            git apply --check "$updatePatch"
            throw "Your folder contains additional differences. No update was applied. Keep the Git errors above."
        }
    }
}
```

The applicability check covers the whole patch before any files are changed. An unexpected local edit stops the update. It does not overwrite unknown changes, skip failed runtime files, use `--reject`, or reset the repository.

## 2. Run the missing migration, then start CareDesk

The earlier instruction saying no new migration was needed assumed the newer Supabase baseline. **This compatible upgrade includes `0006_mask_vehicle_identifiers.sql`; run migrations before starting the application.** Keep your existing database and key configuration.

```powershell
& {
    Set-Location -LiteralPath "C:\Users\Akhil B\Downloads\CareDesk" -ErrorAction Stop

    pnpm check:no-ai
    if ($LASTEXITCODE -ne 0) {
        throw "The no-AI check failed. Keep its error above."
    }

    docker compose up -d redis
    if ($LASTEXITCODE -ne 0) {
        throw "Redis did not start."
    }

    pnpm db:migrate
    if ($LASTEXITCODE -ne 0) {
        throw "Migration failed. Stop here and keep the error above."
    }

    pnpm dev
}
```

If migrations `0001`–`0005` are already applied, the expected migration output is:

```text
Applied 0006_mask_vehicle_identifiers.sql
Committed 1 migration(s).
```

If `0006` was already applied, the runner reports that the database is up to date. It checks existing migration checksums and does not replay an already recorded migration.

No new dependency installation or AI key is needed for this patch on the previously running installation. Keep these settings in the root `.env`:

```dotenv
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
```

If the terminal still supplies an old value for one of those two settings, remove only that process-level override before restarting:

```powershell
Remove-Item Env:LOCAL_ONLY_MODE -ErrorAction SilentlyContinue
Remove-Item Env:EXTRACTION_MODE -ErrorAction SilentlyContinue
```

Keep the existing `DATABASE_URL`, verified TLS configuration and `TOKEN_ENCRYPTION_KEY`. This update does not select a different database or transfer records to another service. The Supabase release continues to permit the selected hosted database while keeping model calls disabled.

### What the missing privacy migration does

Migration `0006` replaces retained full vehicle registrations with masked display values and queues affected in-scope vehicle documents for fresh local processing. Refreshed matching uses the existing encryption key to derive private, account-scoped identifiers. The migration does not attempt to identify vehicles by their visible last four characters.

Affected active alerts wait for refreshed facts; handled decision status/history is preserved. The migration also masks vehicle identifiers in retained snippets, titles and other display text. A rare learned correction rule whose provider scope or label itself contains a full vehicle registration is retired with an audit entry, because the masked value cannot safely identify that rule's original scope.

Some vehicle documents can therefore return to `pending`/processing after the update, and previously reviewed vehicle fields may require fresh confirmation. Allow the existing recovery worker to process the queued records, then review any uncertain results. No model service is involved.

## 3. Check the result

Open a processed document and choose Renewal email, Checklist, Parent message or Payment note. English and Hindi templates, source citations and conservative unknown/conflict handling are included in the combined update. See [the template guide](phase3-templates.md).

Human native-speaker Hindi review remains pending; the [review sheet](hindi-template-review.md) and UI reflect that status. This compatibility repair does not add a separate approve/edit/dismiss workflow; the existing checkout provides preview/copy.

## Verification and scope

The package verification reconstructs the earlier release plus the Supabase update, confirms the original three-file failure, and checks the combined patch in both directions. The patched source is compared byte for byte with the current release, with the intentionally preserved old upgrade guide as the only allowed difference.

Application code is the same code that passed the [Phase 3 verification](phase3-templates-verification.md): 665 application tests, five policy checks, type checking and production builds. The compatibility package additionally includes a fresh run of the historical database-migration and vehicle-privacy tests. Raw outputs and exact patch checks are in `verification/` inside the ZIP.

The Windows working folder and live Supabase database were not accessed from the verification environment. Git's check in step 1 confirms applicability to your actual folder before applying anything. If it reports a new conflict, preserve that output so the changed file can be merged without losing local work.
