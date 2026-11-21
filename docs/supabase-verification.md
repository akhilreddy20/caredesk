# Supabase deployment update: verification

Verified on **22/11/2026 (Asia/Kolkata)** against the source update following strict-local-only release `f863c31`.

This update allows the deliberately configured Supabase PostgreSQL connection while retaining rule-based processing and the prohibition on every LLM/external AI integration. It also provides a production frontend/API/worker image and private Redis configuration. No user database was migrated or live site deployed during verification.

## Checks run

| Check | Observed result |
| --- | --- |
| `pnpm test` | **581/581 application tests**, across **42 files**, passed; **5/5** Node policy/migration checks passed |
| `pnpm typecheck` | Shared, API and web TypeScript checks passed |
| `pnpm build` | Shared/API compiled and Vite production assets built successfully |
| `pnpm check:no-ai` | Passed: **124 runtime source files**, workspace manifests, lockfile and **436 installed dependency directories** checked |
| Production startup smoke | `pnpm start` with `NODE_ENV=production` served the actual compiled SPA and API successfully |
| Docker/Compose configuration | YAML parsing and TLS, ports, private Redis, non-root runtime and required artifact/OCR configuration checks passed |
| Whitespace/patch checks | `git diff --check` passed; archive verification separately records patch application and byte comparison |

The production build reported upstream Zod comment-annotation warnings and Vite's large-chunk advisory. They did not prevent the build. Bundle splitting was not part of this storage/deployment change.

## Supabase and no-AI boundary

Tests cover accepted Supabase direct/session hosts on port 5432, rejection of other destinations and transaction-pooler port 6543, verified TLS requirements, relative CA paths, URL override rejection and private Redis. The same storage policy is used by environment validation, the runtime guard, database construction and the pre-build migration CLI.

The runtime guard permits only the configured storage host/port tuples and the supported Google OAuth/Drive/Gmail HTTP destinations. A PostgreSQL exception does not grant HTTP access to that hostname or permission to send requests to AI endpoints. `EXTRACTION_MODE=rules` and `LOCAL_ONLY_MODE=true` remain mandatory. Legacy external AI approval and draft-polishing routes remain unavailable.

This is a supported Node transport and source/dependency check, not an operating-system firewall or a claim about arbitrary replacement native programs.

## Production startup observations

The smoke test used synthetic OAuth/application secrets and intentionally unavailable loopback PostgreSQL and Redis. Workers and OCR were disabled for this startup check. It exercised the normal compiled entry point, static frontend serving, cookie configuration and runtime network guard:

| Request / behavior | Result |
| --- | --- |
| `/` and `/sources` | 200, built React HTML |
| Built JavaScript asset | 200, JavaScript content type |
| Unauthenticated `/api/users/me` and `/api/privacy/settings` | 401 |
| Unknown `/api` route | 404 JSON, without an HTML fallback |
| `/.env` | 404 |
| `/api/auth/google` | 302 to Google with the configured HTTPS callback and secure httpOnly login cookie |
| `/api/health` | Expected 503 because PostgreSQL/Redis were intentionally absent; reports rules mode and unavailable/blocked external AI |

The 503 is a deliberate readiness failure in the isolated smoke, not evidence of a working hosted database. The full fixture tests exercise processing separately.

## Pipeline regression

The full-suite integration test used fixture Google adapters, in-memory job dispatch and PostgreSQL through PGlite. Its eight source items produced:

- Seven assigned records and six automatically accepted records.
- Two initial review cases, both explicitly confirmed for the reviewed scenario.
- Four cross-source links, two conflicts and three coverage gaps.
- Nine prioritized actions after those two reviews, with English/Hindi wording.
- Zero outbound AI requests.

That integration test deliberately disables OCR for its unreadable-image review case. Native OCR and synthetic extraction measurements are documented separately in the [previous extraction report](local-only-refactor.md#verification-results). This update does not change the extraction algorithm, and no new production-document accuracy claim is made.

## Limits and deployment work remaining

Docker is unavailable in the verification environment, so the supplied image was **not built or started here**. CI now includes an image-build step; that future CI run has not been claimed as completed. The production startup smoke ran compiled Node code outside a container.

No actual Supabase credentials, trusted project certificate, Redis deployment, public DNS/HTTPS reverse proxy, Google OAuth account exchange or real-user documents were used. Validate those on the selected host using the [deployment guide](supabase-deployment.md). The source archive includes the exact test/build/startup logs under `verification/` and a Windows upgrade guide.

The existing SQL migration files and API data contracts are preserved. Selecting another database does not transfer records. Keep the existing encryption key, records and migration ledger when upgrading an existing installation.
