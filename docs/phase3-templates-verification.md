# Phase 3 template patch: verification

Verified on 22/11/2026 (Asia/Kolkata) against the Supabase/no-AI source baseline `e51064a64e785c6df2ab559e7a482fce4974635c`.

## Results

| Check | Observed result |
| --- | --- |
| `pnpm test` | **665 application tests passed** in 45 files; **5 policy regression checks passed**; no failures |
| Draft renderer | 43 tests passed: all four types, English/Hindi, missing/conflicting facts, masking, safe substitution, payment wording and document-specific checklists |
| Locale catalogue | 17 tests passed: strict schema, unknown slots, locale identity, pending human review, local loading and adding a language file |
| Linked draft context | 19 pure resolver tests and 8 PGlite database tests passed: ownership, bounded traversal, revisions, ambiguity, amounts, contact evidence and provenance |
| Draft service | 11 tests passed: compatible response fields, validation, authorization, fingerprints and forbidden external polishing |
| HTTP integration | Existing 9-test pipeline suite passed, including all **8 kind/language combinations**, source citations, a changed linked item, unauthorized access and forbidden external AI |
| `pnpm typecheck` | Shared, API and web TypeScript checks passed |
| `pnpm build` | Shared, API and production web build passed; locale assets copied into the compiled API |
| `pnpm check:no-ai` | Passed for 128 runtime source files, workspace manifests, lockfile and 436 installed dependency directories |
| Compiled locale preview | Loaded English/Hindi from API build output and rendered 8 complete examples plus 2 missing-data examples; zero fetch attempts |

The focused test counts are subsets of the 665 application tests, not additional tests. The archive's `verification/` folder contains raw test/typecheck/build/no-AI logs and the compiled preview script/output. The package check records forward/reverse applicability and byte-for-byte comparison with the release source.

The web build emits non-fatal upstream Zod annotation warnings and a bundle-size advisory. They do not prevent compilation. No dependency changes were made to address them in this narrowly scoped patch.

## What the integration checks establish

The test harness uses actual local document readers, the application's HTTP controllers and PGlite PostgreSQL. Google listings/content and queue transport are test substitutes. Draft requests resolve the policy, notice and receipt through stored links. The HTTP draft test checks that:

- The latest premium comes from the receipt and the stated payment amount comes from the notice, with separate field source IDs.
- Conflicting policy/notice expiry dates remain unknown and require review.
- A provider email is used only from retained source metadata/evidence.
- Every returned source is owned by the requesting account and carries its original link and revision.
- A modified, pending linked record stops supplying its old amount and changes the draft context fingerprint.
- All four English/Hindi draft types render locally, the parent message stays on one paragraph, and external polish/approval requests remain forbidden.

The compiled preview is entirely synthetic. Example Insurance, the example recipient, names, amounts and Google item links are illustrative; they are not live records or deliverable messages.

## Scope and limits

This patch changes the draft engine, draft context/API metadata, draft preview/copy interface and locale asset copying. It does not change extraction, rule-based linking, action rules, scheduling, escalation, channels, privacy policy, database migrations or environment settings. Its source patch does not touch the older `docs/local-only-upgrade.md` that differed in the user's working folder.

The checked-out application has preview/copy drafts. It does not expose a separate draft approve/edit/dismiss workflow; the patch preserves existing behavior and does not claim to implement or verify absent Phase 3 features.

**Native-speaker Hindi review remains pending.** Automated wording review and rendering tests cannot substitute for that human review. Locale review status remains `draft`, reviewer/date remain null, and the UI displays that status. The [review sheet](hindi-template-review.md) provides concrete text and sign-off instructions.

The Windows working folder, real Google account, live Supabase connection, actual browser clipboard permission and production deployment were not operated in this verification environment. The patch was prepared and tested here for the user to apply to their existing working installation. Extraction algorithms and fixtures are unchanged; a new extraction-accuracy claim is not made for this draft-only patch.
