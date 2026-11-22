# Phase 4 patch: local triage, photo checks and evaluation

This patch extends the existing rules-only CareDesk application. Google Drive and Gmail remain the connected sources for tracked documents. OCR and extraction run on the CareDesk application server; Supabase remains an allowed destination for retained records. No language-model integration, external AI SDK or model endpoint is introduced.

## Scope of the available checkout

The supplied checkout did not contain the previously referenced WhatsApp, PWA, email-forwarding or chat-export intake adapters. Their original channel specifications were not available in the source. This patch does not claim that those missing integrations are connected or that a temporary photo check saves a tracked document.

| Input | Actual behavior in this checkout |
| --- | --- |
| Selected Google Drive folder | Existing file discovery, processing, review, linking and action pipeline continues. |
| Selected Gmail label/query | Existing message discovery and local text/rules processing continues. A forwarded message already in this Gmail source is still a Gmail message. |
| Camera or device photo library | `/capture` checks a selected JPEG/PNG on the device and can run temporary server OCR. It does not create an item or save the original. |
| Image saved from WhatsApp | The same photo-check page accepts an image the user has saved and selected. No WhatsApp webhook, account connection or message-send operation exists. |
| Installable/offline PWA capture or share target | No such adapter is present in this checkout. The mobile file input can request the device camera where the browser supports it. |
| Dedicated email-forwarding address | No CareDesk inbound-email address, forwarding receiver or new attachment adapter is present. |
| Chat-export import | No chat-export parser or tracked import flow is present. |

These omissions need the actual channel implementation/specification before those input flows can be preserved or integrated. Existing scheduling, alert decisions, draft templates and source connections are not replaced by the photo-check endpoint.

## Rules-only metadata triage

Triage reads four kinds of information:

1. The account's exact sender-domain allow-list for Gmail messages.
2. English/Hindi keywords in the subject, title or filename.
3. The reported file type and, for files, whether its extension agrees.
4. A server-computed SHA-256 content hash for reusing an earlier triage decision.

The decision uses deterministic rules. It does not call a model or the extraction classifier. Body text and OCR text are deliberately ignored by metadata triage, even though the compatibility input interface still accepts a `text` property. The existing local OCR/extraction pipeline reads content separately.

Supported automatic file triage covers PDF, JPEG, PNG and DOCX; Gmail messages use `message/rfc822`. Missing or unsupported types, a filename/type mismatch, missing subject/filename, unrecognised document keywords, or an unlisted/malformed Gmail sender add review reasons. An allow-list match is a classification signal, not proof of email authentication, payment, coverage or urgency.

Allow-list matching is exact. A lookalike suffix, a display name or a subdomain does not inherit another domain's entry. For example, allowing `insurer.example` does not automatically allow `claims.insurer.example`.

### Content-hash cache

The cache stores only triage results in application-process memory. It does not store original bytes, full email bodies, acquired OCR text, filenames or full sender addresses.

- The lifetime is **five minutes**.
- The process holds at most **512 decisions**, with at most **64 per account**.
- The key includes the account identity hash, content hash, rules version, normalized decision metadata and normalized current sender allow-list.
- Account existence is checked on every lookup. Gmail decisions also use the current sender settings, including on a potential hit, so an allow-list change cannot reuse an obsolete trust decision.
- A missing or invalid content hash bypasses caching.
- Account deletion clears that account's cached decisions and prevents both an in-flight lookup and a later-resuming Drive download from repopulating them.

The Drive path hashes fetched file bytes; the Gmail path hashes the fetched message text. Metadata is included separately in the cache key, so a changed title, filename, file type or sender affects the decision. This is a cache of **triage decisions**; it does not skip required OCR, validate unchanged extracted fields, or declare unrelated documents duplicates.

## Photo checks at `/capture`

The page asks the user to **hold steady, avoid shadows and keep all four page corners visible**. Camera and saved-WhatsApp selections share the same photo checker.

### On the device

The first check stays in the browser. It validates the image signature and dimensions before decoding, then samples pixels for basic resolution, brightness, contrast, likely blur and uneven-light warnings. These are advisory image checks, not OCR results or a calibrated probability that extraction will be correct.

Both client and server accept JPEG/PNG up to **10 MiB**, **20 megapixels** and **10,000 pixels on either side**. The browser analysis uses a bounded downsample. Preview URLs and decoded resources are released when the photo is discarded or the component closes. Originals are not written to browser local storage or an offline cache.

A user can retake the photo, choose a clearer image, or discard it. Choosing a file alone does not call the server.

### Temporary local OCR

Choosing **Check with local OCR** submits the selected image to the CareDesk application server through the authenticated, CSRF-protected endpoint:

```text
POST /api/capture/preview
Content-Type: multipart/form-data

image: one JPEG/PNG
selectionId: UUID identifying this browser selection
channel: camera | whatsapp
```

The endpoint invokes the existing local OCR and rules extractor. It does not create a source, item, extraction record, queue job or original-file store. The response contains bounded quality metadata: selection ID, channel, OCR confidence when available, quality state, document-type hint, extraction confidence, review-reason codes, `stored: false` and `aiBytesSent: 0`. It returns no raw OCR text or extracted personal fields.

Only one preview can run for an account at a time, with four concurrent previews per application process. Busy requests receive a retryable response. The request's image buffer is cleared on completion or failure; this does not claim secure erasure of every JavaScript string or transport buffer.

The selection ID prevents a late response from attaching to a different photo. Changing the input channel resets the photo selection. The page clearly explains that local OCR means the **application server**, not necessarily the user's phone or computer.

### Retake versus unavailable OCR

- **Confidence below 0.7:** recommend a retake and remind the user to review results.
- **No readable text:** recommend a retake even if no numeric confidence could be measured. The UI does not invent a zero score.
- **OCR unavailable, disabled, missing language data or timed out:** explain that the local OCR setup needs attention. Taking another photo is not presented as a fix for a missing OCR installation.
- **Readable result:** still ask the user to check names, dates and amounts; readability does not prove factual accuracy.

Use the existing Drive or Gmail connection to add a tracked record. The photo-check page is useful before doing that, but it is not a substitute intake adapter.

## Evaluation at `/evaluation`

Run the evaluator from a full source checkout with local English/Hindi Tesseract data available:

```powershell
pnpm eval:caredesk
```

This command runs the existing local evaluator with publication enabled. It produces a validated synthetic aggregate report for `GET /api/evaluation/report`, writes it to the source/runtime report asset, and makes it available to the Eval page. A later API build copies the report asset into its compiled output. The page reads a report; it does not launch an evaluator against a user's documents.

The three headline values measure **the same 16 documents and 160 exact field comparisons**:

| Mode | Enabled behavior |
| --- | --- |
| Generic rules | Generic labels/parsers, with provider profiles and learned corrections disabled. |
| With provider profiles | The same fixtures with provider-specific labels enabled. |
| After user corrections | The same fixtures with profiles and rules learned from five separate source-backed corrections. |

The scored set comprises eight original fixtures, two English/Hindi scan fixtures, two provider-label fixtures and four held-out correction fixtures. The five teaching documents are excluded from every headline denominator. The local classifier's training corpus is separate. All three stages reuse the same acquired text and OCR output so acquisition differences do not change the comparison. Timings include the shared acquisition duration plus that stage's extraction time.

Missing values, review cases and incorrect fields remain in the score. The page also reports document-type accuracy, person assignment, review rate, pipeline failures and time per document. The exact fixture hash, run timestamp and limitations are available on the page. Provider-specific synthetic examples test the label behavior; they are not evidence of production-wide accuracy.

The report is published only after a complete guarded run with required OCR. A missing, invalid or runtime-mismatched report shows an unavailable/stale state instead of invented measurements. The runtime fingerprint covers compiled readers, rules, assignment, OCR code and the classifier training corpus. If evaluation fixtures change, rerun the evaluator deliberately: their identity is recorded in the report, but the deployed API does not read the full fixture collection to compare it on each request.

### AI-transfer line

For an available validated report, the page shows:

> Data that left the server: 0 bytes to AI services

The line is scoped to **that synthetic fixture run**. The evaluator records parent-process transport attempts, uses the application network guard and keeps local OCR in its guarded worker. The statement does not replace the existing disclosures about Google requests, browser/API traffic or Supabase storage. It is not a claim that historical releases sent no data.

Measured accuracy percentages belong in the generated report and release verification. This guide does not hard-code a score.

## Settings and retained data

`/settings` displays **Processing: fully local** when the server reports rules-only processing with external AI disabled. The accompanying text explains the application-server boundary and the configured Supabase destination.

The page lists retained account/Google connection data, family names and aliases, dates of birth, source settings/IDs/links, masked metadata, extracted fields, short evidence/search chunks, corrections, links and action decisions. It also lists masked vehicle suffixes/private matching identifiers, email headers and excerpts capped at 1,500 characters, learned provider/sender labels and positions, and audit history. Generated draft bodies and original document files are not retained. The existing delete-data control remains available.

The short-lived triage cache and temporary photo buffers do not turn into stored originals. The fixed no-AI policy and dependency/network guards remain in effect. Existing English/Hindi templates remain local; human native-speaker Hindi review is still pending and must not be described as completed.

For a reproducible demonstration, use [the Phase 4 demo script](phase4-demo.md).
