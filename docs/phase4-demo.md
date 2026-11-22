# Phase 4 demo: local processing and the correction moment

This script demonstrates the behavior actually present in the checkout. It uses synthetic fixture records for repeatable measurements and a real HTTP correction path in the test harness. It does not demonstrate a live WhatsApp webhook, PWA intake, forwarding address or chat-export import; those adapters are absent from the available source.

The application continues to use the existing Drive/Gmail sources for tracked documents. Keep the working Supabase configuration, encryption key, `EXTRACTION_MODE=rules` and `LOCAL_ONLY_MODE=true`. No AI key is required.

## Before the demo

Use the full source checkout and complete its existing setup. Install local Tesseract with English and Hindi language data for real scan evaluation. Keep secrets and personal documents out of the demo materials.

From the repository root, run:

```powershell
pnpm eval:caredesk
pnpm demo:correction
```

Check each command's exit status before presenting results. The first command publishes the measured fixture report. The second runs the focused HTTP correction integration test. These commands build the API, so run them before starting `pnpm dev`, or stop the development process first. They do not require access to the user's live Google inbox or mutate the user's Supabase records.

After the commands finish successfully, start the application with its normal local run steps and sign in. Open `/settings`, `/evaluation` and `/capture` during the walkthrough. If the evaluator cannot complete required OCR, show the setup error and unavailable report honestly; do not quote assumed scores.

## 1. Show the processing boundary

Open `/settings`.

Suggested narration:

> “OCR and extraction run on the CareDesk application server. No language model processes these documents. Our configured Supabase database stores the retained records listed here. The originals and full email bodies are not retained by CareDesk.”

Point to **Processing: fully local**, the database location, the stored-data list and the deletion control. Explain that “local” describes where the processing runs; it does not mean all application data stays on the phone. Leave the configured sender allow-list as agreed for the demo account. A matching sender domain is a useful rule signal, not proof that a message is authentic.

## 2. Show three numbers on the same fixtures

Open `/evaluation` and refresh the published report.

Point to the three field-accuracy cards:

1. Generic rules.
2. With provider profiles.
3. After user corrections.

Read the numbers actually displayed. Each card scores **16 synthetic documents × 10 fields = 160 exact comparisons**. The same document set and acquired OCR text are used in all three modes. Five teaching documents are excluded; four different documents test what the learned label does afterward.

Open the detail table to show document-type/person assignment accuracy, review rate, processing failures and timing. Explain any differences reported by the evaluator. Review cases and missing values are still counted. The small synthetic benchmark is a regression demonstration, not a promised success rate on arbitrary family paperwork.

Point to:

> “Data that left the server: 0 bytes to AI services.”

Explain that this is the measured, guarded fixture run. It does not describe Google source reads or ordinary traffic to the configured database. The report's timestamp, fixture identity and limitations remain visible for review.

## 3. Demonstrate the correction moment through HTTP

Show the output from:

```powershell
pnpm demo:correction
```

The command runs the existing application controllers, local rule learner and database behavior in the integration harness. Google content and queue transport are fixture substitutes, and the database is isolated PGlite, not the user's live Supabase project. This focused test deliberately disables OCR because its teaching source is an email text fixture; the evaluator separately exercises native OCR on scans.

Walk through the tested sequence:

1. **Read the first synthetic notice.** It contains `Cover checkpoint: 20th Dec 2026`, a label the generic date rules do not recognize as the current expiry. The expiry initially stays unknown.
2. **Correct the field through the real HTTP API.** The test calls `PATCH /api/documents/:id/fields` with the current revision, `expiry_date: "2026-12-20"`, `reviewed: true`, and a learning hint for the label `Cover checkpoint`.
3. **Show the learned rule.** It is scoped to the known provider, contains the field and verified label, and has one supporting correction. It does not contain the corrected literal date.
4. **Introduce the next notice from the same sender.** This is a different fixture with `Cover checkpoint: 28th Dec 2026`. The same local pipeline reads **28/12/2026**, rather than repeating the first document's **20/12/2026**.
5. **Show control over learning.** The test deletes the rule and reprocesses the second notice. Its unrecognized expiry returns to unknown. Audit events record creation/application/deletion, and another account cannot delete the rule.

Suggested narration:

> “I taught CareDesk which label holds the expiry date. It reads the next document again and finds that document's own date. The rule stores where to look, not the date I corrected.”

The Eval page also shows a **separate synthetic one-correction replay** from its report. Its provider and dates come from that report and may differ from the HTTP demonstration above. The three accuracy cards use five teaching corrections; the displayed correction moment demonstrates what happens after one. Do not describe the report replay as a live user upload or mix its dates with the HTTP test's dates.

## 4. Demonstrate camera/WhatsApp photo quality

Open `/capture` and choose **Camera or photo library**. Use a synthetic document photo or a document the presenter is authorized to process.

1. Point to “hold steady, avoid shadows” and the guidance to keep the full page visible.
2. Take or select a JPEG/PNG. The device performs basic dimension, light and sharpness checks and shows the preview. This first step does not upload the photo.
3. If the photo looks poor, use **Retake photo**. The browser check is advisory and does not claim that every field is readable.
4. Choose **Check with local OCR**. This sends the selected photo to the CareDesk application server for a temporary local OCR/rules check.
5. Show the actual response. A low confidence or no-readable-text result recommends a retake. A missing/disabled/timed-out OCR setup shows an unavailable explanation instead of a made-up confidence score.
6. Discard the image when finished.

If demonstrating the WhatsApp option, save a synthetic photo from WhatsApp first and choose **An image saved from WhatsApp**. State that this is an ordinary user-selected image; CareDesk is not connected to the WhatsApp account and sends no message.

The preview endpoint retains no original, creates no document record or queued job, and returns only quality metadata. To add a tracked document, use the existing connected Drive folder or Gmail source. The photo check does not demonstrate the absent WhatsApp/PWA/forwarding/chat-export adapters.

## 5. Close with review and retained-data controls

Return to a tracked document from the existing sources. Show evidence and review reasons before relying on any date or amount. For uncertain photos, show the clearer-photo link. In Settings, show learned rule deletion and the existing delete-all-data control without triggering deletion during the demo.

If showing English/Hindi draft templates, keep their language-review status visible. Human native-speaker review of Hindi remains pending.

## What to record after a real run

- The actual three accuracy values, shared denominator and review rates from the published report.
- Any reported incorrect fields, OCR/setup failures or limitations.
- Whether the HTTP correction test passed and printed the distinct next-document date.
- The actual photo-check outcome, including unavailable OCR if that is what occurred.
- The release/fixture version used, without including personal source text or credentials.

Do not replace a failed result with a scripted success or present the missing channel adapters as working. The companion [implementation guide](phase4-local-intake.md) describes the current boundary in detail.
