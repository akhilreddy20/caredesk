# Synthetic Phase 2 fixtures

All names, policies, vehicles, dates, amounts, and report contents in this folder are synthetic test data. Email addresses use reserved `.example` domains. These fixtures never represent a connected user's documents.

`manifest.json` fixes the rules clock at **21 November 2026** and defines three family members plus eight source records. `contentPath` points to real PDF, DOCX, PNG, or EML bytes for ingestion tests. `textPath` supplies the independent canonical text used by the extraction evaluator for text cases. Image cases send the original synthetic image to vision.

Each case has an independent `expectedPath` and an explicit `mockResponsePath`. The mock response file is an array of scripted raw JSON replies under `responses`. The Hindi lab case starts with malformed JSON and succeeds on the second reply. The evaluator never silently substitutes expected values for a live model response.

## Scenarios

| Case | Intended result |
| --- | --- |
| health-dad | Dad's Star Health policy expires 15/12/2026; alias `Ramesh K.` |
| renewal-dad | Gmail links to that policy using provider and suffix `4321`, but states 20/12/2026 |
| receipt-dad | Linked ₹18,000 receipt differs from the ₹18,420 renewal notice |
| rc-mom | Mom owns TS09AB1234; no motor policy or PUC is supplied, and no health cover is found for Mom |
| lab-mom-hi | Hindi name and Devanagari date; assigned to Savitri |
| blurry-warranty | Partial vision input with no readable owner/expiry; low confidence and review required |
| motor-self-overdue | Self's motor policy expired 01/11/2026 with no later renewal receipt |
| renewal-self-unpaid | Matching motor renewal notice is payable by 25/11/2026 without a receipt |

## Evaluation

Run `pnpm eval:extraction` with `ANTHROPIC_API_KEY` configured for **live** extraction. It sends only these synthetic fixtures. Run `pnpm eval:extraction --mock` for a reproducible, explicitly scripted contract check. The latter does **not** measure Anthropic extraction accuracy.

The evaluator displays expected and actual values for every output field. Its overall metric is exact equality on ten structured factual fields per document: document type, person, provider, reference suffix, amount/currency, issue/expiry/due dates, covered persons, and vehicle registration. Free-form summary, confidence and evidence are displayed and schema-validated but are not exact-string accuracy metrics. Thus eight fixtures produce 80 scored fields. Optional `--report=report.json` saves the same results as JSON. A missing live API key exits with status 2 and reports accuracy as not measured; failed fixtures exit with status 1.

Source text can contain an identifier to exercise redaction. Expected and persisted structured outputs retain only the last four characters. PDF and DOCX text extraction, queueing, linking, assignment, action rules and persistence are verified separately by the API integration tests.
