# Synthetic CareDesk fixtures

Every person, identifier, document, email, and amount in this directory is synthetic. The fixed scenario date is **21/11/2026**. Do not replace these fixtures with private family documents: the evaluator prints their expected and actual fields.

The current parser uses **explicit local rules, with no LLM, embedding model, OCR, or API request**. PDF, DOCX, and email originals exercise the separate reader/integration tests. The extraction evaluator uses the checked-in text sidecars to measure field parsing independently of readers.

## Scenarios

| Case | Intended result |
| --- | --- |
| health-dad | Dad's Star Health policy expires 15/12/2026; alias `Ramesh K.` |
| renewal-dad | Gmail links to that policy using provider and suffix `4321`, but states 20/12/2026 |
| receipt-dad | Linked ₹18,000 receipt differs from the ₹18,420 renewal notice |
| rc-mom | Mom owns TS09AB1234; no motor policy or PUC is supplied, and no health cover is found for Mom |
| lab-mom-hi | The original name `सावित्री` and Devanagari report date are parsed; the family alias assigns it to Savitri |
| blurry-warranty | The image yields **no inferred facts**; it requires manual entry and has document type `other` until reviewed |
| motor-self-overdue | Self's motor policy expired 01/11/2026 with no later renewal receipt |
| renewal-self-unpaid | Motor renewal notice is payable by 25/11/2026; its **previous-policy** expiry is kept separate from a current expiry and requires manual review |

The unreadable image's expected output changed when remote vision was removed: no code reads its pixels or guesses a warranty type from its filename. All text fixture reference facts remain unchanged. The Hindi report's original reference still uses `Savitri`; the parser returns the directly supported name `सावित्री`. The unpaid renewal notice's reference includes its previous policy's expiry, while the local parser conservatively leaves the current expiry null. The evaluator reports both mismatches rather than rewriting references to inflate the score. Family assignment is tested separately through its aliases, and historical dates can be completed through manual review.

## Evaluation

```sh
pnpm eval:extraction
pnpm eval:extraction --report=extraction-report.json
```

No provider keys are required. `--mock` remains a compatibility alias, but invokes exactly the same actual local parser; there are no scripted provider responses.

The evaluator displays expected versus actual values for each output field. Its metric is exact JSON equality on ten factual fields per case: document type, person name, provider, reference suffix, amount/currency, issue/expiry/due dates, covered persons, and vehicle registration. Eight cases therefore produce **80 scored fields**. Summary, confidence and evidence are displayed as diagnostics and must pass the schema. Confidence is a rule-completeness score, not a calibrated probability.

An unreadable scan is a successful safe outcome when the record has no inferred facts and requires review. This benchmark does not measure image recognition. It is also too small to establish parsing accuracy across arbitrary insurers or real documents. Unsupported formats, ambiguous fields, invalid dates and missing required facts must be reviewed.

The script exits with status **1** if any factual field differs from its reference, and **2** for invalid arguments or missing compiled code. The source-spelling and historical-expiry mismatches therefore produce exit 1; read the printed failure list. An explicit `coverage_start_date` is parsed and schema/evidence validated when present, but is not added to the original ten-field metric.

Source text intentionally includes identifiers to exercise masking. Returned/persisted fields retain only the last four characters. Expected outputs never contain full identifiers. No original document or email body is persisted by the application.
