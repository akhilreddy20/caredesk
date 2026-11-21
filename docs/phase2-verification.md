# Phase 2 verification

Verified on 21/11/2026 against the CareDesk repository copy in this workspace. The Windows folder `C:\Users\Akhil B\Downloads\CareDesk` was not mounted here; the delivery includes a checked update patch and the complete source.

## Results

| Check | Observed result |
| --- | --- |
| `pnpm test` | **279 tests passed across 24 files** |
| `pnpm typecheck` | Shared package, API and web passed |
| `pnpm build` | Shared package, API and web production builds passed |
| `pnpm audit --prod --audit-level=high` | No known vulnerabilities reported |
| `pnpm demo:phase2` | End-to-end fixture flow passed |
| `pnpm eval:extraction --mock` | **80/80 factual fields matched; zero failed fixtures** |
| Live extraction evaluation | **Not measured**: `ANTHROPIC_API_KEY` unavailable in this session; evaluator exits with explicit status 2 |
| `pnpm dev` launch smoke | Web returned 200, private API returned 401 without a session, Vite API proxy reached the Phase 2 health route |

The launch smoke used temporary synthetic configuration, test mode, and disabled workers. Its health response was correctly **503/degraded** because a live PostgreSQL endpoint and Redis were intentionally absent. This confirms process startup and proxy wiring; it does not verify the user's OAuth, Supabase, Redis, or provider credentials.

The frontend production build emits nonblocking dependency annotation and bundle-size warnings. It still completes successfully. The Phase 1 frontend remains the sign-in/onboarding/source-preview interface; the new action and document flows are REST APIs.

## End-to-end fixture result

The integration test runs the compiled NestJS application with real authentication, CSRF and DTO validation. Both actual migrations execute in PGlite/PostgreSQL with pgvector. Real PDF and DOCX bytes pass through their readers, email text passes through extraction, and the image fixture reaches the vision-input boundary. Google, Anthropic, embeddings and queue dispatch use explicitly scripted substitutes.

| Output | Count |
| --- | ---: |
| Source items and structured records | 8 |
| Records assigned to family members | 7 |
| Expected review records | 1 |
| Cross-source/person links | 4 |
| Conflicts | 2 |
| Coverage gaps | 3 |
| Prioritized actions | 9 |

The links connect Dad's renewal notice and receipt to his Drive policy, Self's motor renewal notice to its policy, and Mom's Hindi lab report to Mom.

The two conflicts are concrete:

- Dad's Drive policy expires on **15/12/2026**, while the linked Gmail notice states **20/12/2026**.
- The linked receipt records **₹18,000**, while the renewal notice requests **₹18,420**.

The gaps are Mom's missing verified current health insurance, plus missing current motor insurance and PUC for the registration in her RC. Alerts describe missing connected records; they do not assert that coverage does not exist elsewhere.

### Prioritized fixture feed

| Severity | Kind | Result |
| --- | --- | --- |
| Critical | Overdue | Self's motor insurance expired on 01/11/2026 |
| Critical | Payment due | Self's premium is due on 25/11/2026, without a matching receipt |
| Critical | Missing | Current PUC for Mom's RC registration not found |
| Critical | Missing | Current motor insurance for Mom's RC registration not found |
| Critical | Missing | Verified current health insurance for Mom not found |
| Warn | Payment due | Dad's ₹18,420 notice is due on 10/12/2026; the differing receipt does not prove this payment |
| Warn | Expiring | Dad's recorded policy expiry is 15/12/2026 |
| Warn | Mismatch | Receipt and notice amounts differ |
| Warn | Mismatch | Linked expiry dates differ |

Ordering is severity, then due date, then stable ID. Rows tied on severity and date can have a different relative order in a newly seeded database.

## Accuracy and failures

The evaluator scores ten factual fields per fixture: `doc_type`, `person_name`, `provider`, `reference_last4`, `amount`, `issue_date`, `expiry_date`, `due_date`, `covered_persons`, and `vehicle_reg`. Summary, confidence, and evidence are printed as diagnostics and validated, but excluded from the accuracy denominator.

**Scripted agreement is 100% (80/80). It is not measured model accuracy.** Expected values and scripted raw responses are separate files. No live Anthropic or Voyage requests were made during the tests.

The expected exception cases are:

- `blurry-warranty`: `needs_review`, with low confidence, no supported expiry, and no assigned family member.
- `lab-mom-hi`: intentionally malformed JSON on the first attempt, followed by valid structured output on the single local retry.

There are no remaining failed automated tests or factual fixture comparisons. A live quality/latency assessment remains unperformed because no provider credentials were available. The eight synthetic cases do not estimate accuracy across arbitrary Indian paperwork, handwriting, camera quality, or layouts.

## Important regression coverage

The tests verify real PostgreSQL constraints, tenant isolation and default-deny RLS; Phase 1 data preservation; coverage-array cleanup and account deletion; actual full-text/vector queries; Hindi aliases and ambiguous names; renewal-cycle boundaries; stable deduplication and user statuses; bilingual cache behavior; invalid date evidence; source/version changes; preservation of manual corrections; correction provenance; full-email exclusion; sensitive-number masking; safe worker failure reasons; and durable queue-delivery recovery.

Integration review found and corrected these issues before delivery:

1. Full account deletion initially conflicted with the covered-member cleanup trigger. Account cascades now let the extraction foreign keys delete rows directly.
2. Notices without issue dates could not produce receipt amount conflicts. Explicit due/expiry dates now provide the documented bounded renewal-cycle anchor without inventing missing dates.
3. Old source summaries and quotes could reintroduce a corrected amount in search. Corrected retrieval now uses canonical corrected fields and explicit provenance.
4. Certain alternating or terminal alphabetic policy-number segments escaped redaction. Labelled token masking now covers those patterns before PAN/Aadhaar subsegments.
5. Crashes or Redis startup failures could leave work undispatched. PostgreSQL records processing intent, Redis persists jobs, and startup/periodic recovery rechecks current eligibility under a short row lock.
6. Stalled jobs and late duplicate failures could leave incorrect states. Terminal failure reconciliation and revision guards prevent stale writes and release incomplete-work gating appropriately.

## Reproduce

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm demo:phase2
pnpm eval:extraction --mock --report=extraction-contract-report.json
```

For a live extraction evaluation, add `ANTHROPIC_API_KEY` to the existing local `.env` and run:

```bash
pnpm eval:extraction --report=extraction-live-report.json
```

For connected processing, configure both Anthropic and Voyage, start Redis, apply the additive migration, sign in, and invoke `/api/sync`. The README contains the complete Windows instructions and signed-in browser-console example. Keep the existing database CA and `DATABASE_SSL_MODE=verify-full`.
