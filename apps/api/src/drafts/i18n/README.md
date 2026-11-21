# Draft template language files

These JSON files contain all authored draft wording, labels, warnings and document-specific preparation lists. The renderer fills bounded, typed facts from the server's source resolver. It performs no model or network call.

## Add a language

1. Copy `en.json` to a language-code filename, for example `te.json` or `ta.json`.
2. Change `code`, `name`, `nativeName` and `numberLocale` to match the new language. The code must match the filename exactly.
3. Translate `unknown`, all labels/warnings, all four templates and all 15 document checklists. Preserve slot names such as `{{holder}}`, `{{reference_last4}}` and `{{expiry_date}}`.
4. Keep `reviewStatus: "draft"` until a human native speaker has reviewed the wording. Rebuild/restart the API to copy and reload the catalogue. The language endpoint and draft selector discover the added file without an enum or renderer edit.

`text`, `paragraph`, `details` and `checklist` are the only block types. A fragment can have a condition such as `"when": { "slot": "holder", "present": true }`. Details use `omitIfMissing` to hide optional lines; remaining absent values use the language's explicit `unknown` string. There is no executable expression syntax, recursive interpolation, arbitrary property access or HTML template evaluation.

Language files are validated as a complete set: every known document type, warning, draft kind and slot label must be present. Invalid placeholders, multiline email subjects and multipart parent messages are rejected. Draft source citations and revision checks are handled by the API around the renderer.

## Human Hindi review: pending

`hi.json` is a prepared Hindi draft, **not a human-reviewed translation**. An automated consistency/wording review has been performed; it does not satisfy the requested native-speaker review. The metadata intentionally keeps `reviewer` and `reviewedAt` null.

Ask a native Hindi speaker to review all four draft types and the document checklists with populated, missing and conflicting fields. Check:

- Natural, respectful wording for messages to parents; no assumption about the writer's gender.
- Meaning and consistency of holder, policy reference, expiry date, payment deadline and latest recorded premium.
- Clear distinction between an amount mentioned in a notice and an outstanding balance.
- No statement that payment, renewal, coverage or document collection has already happened.
- Conditional preparation wording: the checklist suggests what to have available and does not claim every provider requires each item.
- Readability of `अज्ञात`, masked references, Indian dates and rupee amounts.
- No grammar change needed when substituting different document-type labels.

After an actual human review, record the reviewer's agreed name/identifier and real review date in `nativeReview`, describe the review in `notes`, and change `reviewStatus` to `native_reviewed`. Do not manufacture a reviewer or mark a model's review as human approval.
