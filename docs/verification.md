# Phase 1 verification record

Verified on 21/11/2026 with Node.js 24.22.3 and pnpm 11.25.0. The documented application prerequisite remains Node.js 22.12 or newer.

## Completed checks

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed with the checked-in lockfile |
| `pnpm typecheck` | Shared package, API, and web application passed |
| `pnpm test` | 41 tests passed across 9 files |
| `pnpm build` | Shared package, NestJS API, and Vite production build passed |
| `pnpm audit --prod` | No reported production dependency vulnerabilities |
| `pnpm dev` startup | Shared watcher, NestJS API, and Vite started together |
| Frontend HTTP | `http://localhost:5173/` returned HTTP 200 and CareDesk HTML |
| Vite API proxy | `/api/users/me` returned HTTP 401 without an authenticated session |
| Health without external services | `/health` returned HTTP 503 with database and Redis marked unavailable |

The startup smoke test used generated test-only secrets, a placeholder Google client, and unconfigured localhost database/Redis addresses. No real credentials or personal data were used or saved. Both development servers were stopped after the check.

## What the tests exercise

The PostgreSQL tests run the actual migration with pgvector in PGlite. They cover tenant constraints, per-provider item uniqueness, cross-account ownership, row-level access denial, member deletion, complete account deletion, HNSW creation, vector dimensions, and short-chunk limits.

The HTTP tests load the compiled NestJS application with its actual middleware, validation pipe, guards, JWT handling, controllers, and SQL services. They exercise family CRUD, Hindi aliases, invalid inputs, source selection, metadata persistence, pagination, masking, cross-account access rejection, language changes, and account deletion. Only the database transport, Google service responses, and Redis readiness are replaced by controlled test implementations.

Security tests check AES-256-GCM integrity and owner binding; OAuth state, nonce, and PKCE; read-only scopes; session audiences and expiry; CSRF and origin checks; credential-safe configuration errors; Indian date/amount formatting; identifier masking; and recovery from a failed Redis readiness connection. Provider tests cover safe Drive queries, sanitized upstream errors, nested MIME/Hindi text, signed page cursors, and source-change races.

## Outstanding live checks

- Google consent, code exchange, token refresh, and actual Drive/Gmail responses require the user's own Google Cloud OAuth client and test account.
- Supabase TLS connectivity and application migrations need the user's Supabase project. PGlite verification is not a live Supabase connection test.
- Docker/Redis availability must be checked on the user's machine; Docker and a running Redis server were not available in this execution environment.
- Visual browser QA and browser interactions were not completed. Local Chromium could not launch because its socket operation was denied, and the cloud browser could not connect to the development server. The production bundle and HTTP behavior were checked; no screenshot or browser-console success is claimed.

Follow [manual-verification.md](manual-verification.md) to complete the live definition of done after configuration.
