# Phase 3 template patch: Windows upgrade

**Earlier Supabase installation:** if the check reports a missing `apps/api/src/common/vehicle.test.ts` together with conflicts in `draft-templates.ts` and `packages/shared/src/index.ts`, use [the compatibility update](phase3-templates-compatibility.md). That earlier source lacks a prerequisite privacy update and needs migration `0006` before startup. The no-migration instructions below apply to the newer baseline stated here.

This patch updates the Supabase/no-AI release with four local draft templates and linked-source citations. It changes no database schema, credentials, dependency versions or storage/network configuration. The earlier `docs/local-only-upgrade.md` is not part of this patch, so the documentation conflict from the previous update does not apply here.

The patch baseline is Supabase release `e51064a64e785c6df2ab559e7a482fce4974635c`. Use Git's applicability check below for your actual working folder; a matching folder does not need that commit in its local history.

## 1. Apply the update

Stop `pnpm dev` with **Ctrl+C**. Download `CareDesk-phase3-templates.zip` into your Windows Downloads folder. Run this entire block in PowerShell. It finds the newest matching download, including a browser-added `(1)` suffix, and keeps all variables within the same block.

```powershell
& {
    Set-Location -LiteralPath "C:\Users\Akhil B\Downloads\CareDesk" -ErrorAction Stop
    $downloads = Join-Path $env:USERPROFILE "Downloads"
    $downloadZip = Get-ChildItem -LiteralPath $downloads -File -Filter "CareDesk-phase3-templates*.zip" -ErrorAction Stop |
        Where-Object { $_.Name -match '^CareDesk-phase3-templates(?: \(\d+\))?\.zip$' } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1

    if (-not $downloadZip) {
        throw "Download CareDesk-phase3-templates.zip into Downloads first."
    }

    $folderName = "CareDesk-phase3-templates-update-" + [guid]::NewGuid().ToString("N")
    $updateRoot = Join-Path $downloads $folderName
    Expand-Archive -LiteralPath $downloadZip.FullName -DestinationPath $updateRoot -ErrorAction Stop
    $updatePatch = Join-Path $updateRoot "upgrade\CareDesk-phase3-templates.patch"

    if (-not (Test-Path -LiteralPath $updatePatch -PathType Leaf)) {
        throw "The selected ZIP does not contain upgrade\CareDesk-phase3-templates.patch."
    }

    Write-Host "Using downloaded ZIP: $($downloadZip.Name)"
    git apply --check "$updatePatch" 2>$null
    if ($LASTEXITCODE -eq 0) {
        git apply "$updatePatch"
        if ($LASTEXITCODE -ne 0) {
            throw "Patch application failed. Keep the Git error above."
        }
        Write-Host "SUCCESS: Phase 3 template update applied."
    }
    else {
        git apply --reverse --check "$updatePatch" 2>$null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "SUCCESS: The Phase 3 template update is already applied."
        }
        else {
            git apply --check "$updatePatch"
            throw "The patch does not match your local changes. No update was applied. Keep the Git errors above."
        }
    }
}
```

The script preserves `.env` and the existing database. It does not force or partially apply a conflicting patch. If the check reports another modified file, merge that file deliberately using the complete updated source under `CareDesk/` inside the ZIP. Keep your existing working folder and environment; do not overwrite it wholesale with older source or regenerate its encryption key. The complete source is also available for a separate comparison folder.

## 2. Start the existing application

Keep these settings in your root `.env`:

```dotenv
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
```

`LOCAL_ONLY_MODE=true` preserves the application's no-AI restriction while the Supabase release permits the configured hosted PostgreSQL connection. Keep your working `DATABASE_URL`, verified TLS settings, Google credentials and encryption key.

If an earlier PowerShell environment value overrides `.env`, remove only these two values from the current terminal before restarting:

```powershell
Remove-Item Env:LOCAL_ONLY_MODE -ErrorAction SilentlyContinue
Remove-Item Env:EXTRACTION_MODE -ErrorAction SilentlyContinue
```

Then run:

```powershell
& {
    Set-Location -LiteralPath "C:\Users\Akhil B\Downloads\CareDesk" -ErrorAction Stop
    docker compose up -d redis
    if ($LASTEXITCODE -ne 0) { throw "Redis did not start." }
    pnpm check:no-ai
    if ($LASTEXITCODE -ne 0) { throw "The no-AI check failed. Keep its error above." }
    pnpm dev
}
```

No new migration or dependency installation is needed for this patch on the working Supabase release. For a fresh checkout, follow the main README setup first. `pnpm dev` and `pnpm build` both copy the language files into the compiled API. Restart the API after changing a language JSON file; editing JSON alone does not trigger TypeScript's watch restart.

For your existing production deployment, rebuild and redeploy through its normal process; the patch does not publish or restart a remote host.

## 3. Review the result

Open a processed document's draft preview and choose:

- **Renewal email:** recipient when supported, masked policy reference, holder, expiry and latest recorded premium.
- **Checklist:** suggested preparation selected by document type.
- **Parent message:** one short paragraph.
- **Payment note:** the amount stated in the notice/bill, with a reminder to check previous payments and the actual balance.

Switch between English and Hindi. Each draft includes source items, and unresolved conflicts stay unknown. If linked records change between preview and copying, review the refreshed draft and copy again. This checkout's existing preview/copy behavior is preserved; a separate approve/edit/dismiss workflow is not implemented by this patch.

Hindi remains visibly marked as awaiting a native speaker's review. See [the review sheet](hindi-template-review.md) for the exact wording and sign-off procedure. See [the template guide](phase3-templates.md) for source selection, API fields and adding other languages, and [the verification report](phase3-templates-verification.md) for checks and limits.
