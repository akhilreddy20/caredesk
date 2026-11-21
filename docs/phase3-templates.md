# Phase 3 section 2: local draft templates

This patch replaces draft wording generation with local, file-based templates. It adds `payment_note`, uses relevant linked records to fill facts, and moves English/Hindi wording into language files. No LLM, external AI SDK, language-model endpoint, or wording-polish call is added.

## Scope and existing workflow

The available Supabase-compatible checkout has a document draft **preview/copy** flow. It does **not** contain a separate Phase 3 approve/edit/dismiss implementation. This patch preserves the available preview/copy behavior and existing draft response fields; it does not invent approval persistence, automatic message sending, or a replacement workflow. A separate Phase 3 branch would need to connect its existing approval/edit/dismiss controls to this generator.

Scheduling, escalation, channels, the action feed, account settings, close-the-loop behavior and the privacy policy remain outside this patch. Draft requests remain authenticated and scoped to the signed-in account. The configured Supabase database can still store retained records; the template engine runs on the CareDesk application server.

## Four draft types

| Kind | Result | How missing facts behave |
| --- | --- | --- |
| `renewal_email` | A recipient when an eligible source contains a contact email, a subject, and a renewal-enquiry body with holder, provider, masked reference, recorded expiry and last recorded premium. An explicit due date is included when available. | Required missing fields display `unknown` / `अज्ञात`. The optional contact and due-date lines disappear when missing. No recipient is invented. |
| `checklist` | Suggested documents to keep ready, selected by the effective document type. The list explicitly distinguishes preparation suggestions from proof that a document exists or that every item is mandatory. | Optional provider/reference/vehicle lines disappear. The holder is marked unknown if unavailable. |
| `parent_message` | One short, warm paragraph asking whether a newer document or receipt is available and offering to check details together. Known expiry and due dates can appear as separate facts within that paragraph. | The greeting becomes generic when the holder is unavailable. Missing dates are omitted. |
| `payment_note` | A note of the amount stated in a notice/bill and its explicit due date, with the previous premium separately labelled when known. It asks the reader to check whether anything remains outstanding. | Missing current payment facts are marked unknown. The note never asserts that a payment was completed or that an old receipt proves the current balance. |

Checklist entries exist for all supported document types: health, term and motor insurance; RC; PUC; driving licence; identity; rent agreement; property tax; utility bill; premium receipt; renewal notice; lab report; warranty; and other.

The renderer formats dates as `DD/MM/YYYY` and formats INR using the selected file's Indian number locale. Policy/reference and vehicle display values retain only the final four characters with a mask. Names and provider values are cleaned before interpolation. A value containing template-like text is inserted as data once; it is never evaluated or interpolated again.

## Source selection and provenance

The API first authorizes the primary document through the existing document service. A bounded database query then gathers its relevant current records. Every link and item join includes the account owner.

For insurance documents, the context is centred on one health, term or motor policy. A draft started from a renewal notice or premium receipt can reach its linked policy and that policy's sibling notices/receipts. Only matching `renewal_notice_for` and `receipt_for` links with a score of at least `0.7` participate. Duplicate links, person-report links and general graph traversal do not expand the draft's context.

For other document types, the current primary document supplies the available facts. A primary document that is stale or still needs review produces unknown factual slots and a review warning. Linked records that need review can be listed as context but do not supply confident values. A usable fact source must be current, in scope, have validated extracted fields, have status `done`, and have extraction confidence of at least `0.7`.

The resolver uses at most 64 source items for a draft. The query also counts the full candidate set so it can detect a larger context. If that limit is exceeded, a warning is returned and factual slots are withheld rather than declaring a partially inspected receipt to be the latest.

### Slot rules

- **Holder, provider and reference:** use explicit extracted values from the selected records. Known provider spellings and assigned member identity can establish agreement. A covered family member is not silently substituted for the policy holder. Contradictory identity facts flag review and prevent filling dependent payment/contact facts.
- **Expiry:** use an explicit expiry from the policy/notice context. Receipt expiry values do not silently replace policy expiry. Conflicting dates stay unknown; the renderer also suppresses the affected slot when its context carries a conflict warning.
- **Due date and current payment amount:** use explicit renewal-notice or utility-bill fields. A policy expiry is not a payment deadline, and a receipt amount is not a current amount payable.
- **Last premium:** use the amount on the latest explicitly dated premium receipt. If a relevant receipt has no issue date, the latest premium remains unknown. Equal latest dates with differing amounts/currencies also produce an unknown value and warning. A policy quotation or renewal notice is not relabelled as a receipt.
- **Provider contact:** use a contact email explicitly labelled in retained source evidence or the bounded email excerpt. A sender address is a fallback only when its domain exactly matches the known provider profile. No-reply addresses are excluded. Conflicting contacts remain unresolved. A source contact is provenance, not proof of sender authentication; the user still reviews it before using it.
- **Vehicle suffix:** display an agreed final-four value when available. A visible suffix never establishes policy identity or creates a new link.

Each response lists the source records considered and provides `fieldSources` for individual selected or conflicting candidate facts. These links let the user open the owned source document and examine the original evidence. An unused older receipt can still appear in the context list because it was considered when choosing the latest receipt.

Draft generation uses retained extracted fields, short evidence snippets and the existing email excerpt of at most 1,500 characters. It does not download an original file, fetch a new email body or persist a newly generated draft body.

## API contract

Routes use the existing `/api` prefix and session authentication.

| Route | Behavior |
| --- | --- |
| `GET /api/documents/drafts/languages` | Returns `{ "languages": [...] }` from the installed language files. Each entry contains `code`, `name`, `nativeName` and `reviewStatus`. |
| `GET /api/documents/:id/drafts?kind=renewal_email&language=hi` | Returns a template draft and its source provenance. Defaults are `kind=checklist` and `language=en`. Unsupported kinds, unavailable language codes and extra query properties are rejected. |
| `POST /api/documents/:id/drafts/polish` | Retained for compatibility but permanently returns a forbidden response. No external polishing implementation exists. |

Existing response fields remain: `kind`, `language`, `subject`, `text`, `sourceItemIds`, `generation`, `reviewRequired`, `missingFields`, `contentVersion` and `correctionVersion`.

Additional fields are:

| Field | Meaning |
| --- | --- |
| `recipient` | Eligible source email for `renewal_email`, otherwise null |
| `sources` | Item ID, masked title, safe source link, source/document type, versions, current flag and review flag |
| `fieldSources` | Slot name to contributing or conflicting source item IDs |
| `warnings` | Localized missing-trust, ambiguity, conflict or context-limit explanations |
| `templateVersion` | SHA-256 of the selected language file |
| `contextVersion` | Fingerprint of selected context, draft kind, language and template version |
| `languageReviewStatus` | `draft` or `native_reviewed`; separate from factual document review |

`generation` remains `template`. `reviewRequired` describes source/fact uncertainty and missing required slots; it is not an approval or a claim that a human has reviewed the language. The template/context fingerprints detect changes and do not grant permission to send anything.

## Frontend behavior

The document page offers the four draft types and loads the language choices from the server catalogue. It displays the recipient when found, missing-data/conflict warnings, and named links to the source records. Hindi templates in draft status display a notice that native-speaker review is pending.

Copying retains the existing subject-plus-body clipboard format. Before copying, the client refreshes the draft and primary source status. If the context, wording or recipient changed, the refreshed draft is shown for another review before copying. A stale or no-longer-ready primary document cannot be copied through that control. Selecting a different document, kind or language does not show the previous selection's cached draft.

There is no message-send operation, email mutation or new Google scope. The existing read-only Google integrations and no-AI checks remain in place.

## Language files and adding a locale

The installed files are:

- `apps/api/src/drafts/i18n/en.json`
- `apps/api/src/drafts/i18n/hi.json`

Each file contains metadata, unknown text, document/slot labels, localized warnings, all four templates, and checklists for every document type. The fixed template grammar supports text blocks, details, a checklist block and conditional paragraph fragments. Placeholders are limited to the declared draft slots; executable expressions and unknown placeholders are rejected.

To add Telugu, Tamil or another draft language:

1. Copy the complete structure of `en.json` into one new UTF-8 file, for example `te.json` or `ta.json`.
2. Set `code` to match the filename, provide the language names, and set a valid number locale such as `te-IN` or `ta-IN`.
3. Translate every text field, including warning text, document names and all checklist entries. Preserve slot names, required-slot arrays, conditions and the four draft-kind keys.
4. Keep `reviewStatus` as `draft` until an actual human native speaker reviews the wording. Record the real reviewer and date only after that review.
5. Restart `pnpm dev`, or rebuild the production application/image. The API build preparation copies the JSON files into the compiled assets, and the running catalogue is cached.

The new language then appears in the draft selector without a TypeScript registry change or database migration. This adds a **draft language**; it does not translate the rest of the application UI or change the existing account language settings.

English must remain installed. An unavailable requested locale returns a validation error rather than silently producing a different language. Invalid or incomplete locale files fail catalogue validation with the affected field paths.

## Native Hindi review

Human native-speaker review is **pending**. Both current files accurately retain draft metadata. Automated wording checks, a model's language ability, passing tests or a developer's metadata edit are not a substitute for the requested human review.

Use [the Hindi review sheet](hindi-template-review.md). It contains all four rendered examples from synthetic facts, the unknown-value case, and a concrete sign-off checklist. After a real reviewer approves the final wording, update `hi.json` with their name, the actual review date, review notes and `reviewStatus: "native_reviewed"`, then rebuild/restart. The schema requires the name and date when that status is used.

## Verification commands

From the repository root:

```powershell
pnpm check:no-ai
pnpm typecheck
pnpm test
pnpm build
```

The patch adds renderer/catalogue, context-selection, database ownership and HTTP coverage for the draft behavior. Run results and counts belong in the release verification report; this guide does not claim a live Supabase deployment, an external message send, or completed human language review.
