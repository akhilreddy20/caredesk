# CareDesk Phase 1 architecture

## Request and data flow

```mermaid
flowchart TD
    Web["React web app"] -->|"Session cookie + CSRF"| API["NestJS REST API"]
    API --> Auth["Google OAuth"]
    API --> Family["Family service"]
    API --> Sources["Sources and ingestion"]
    Family --> DB["Supabase PostgreSQL"]
    Auth --> DB
    Sources --> Drive["Drive read-only API"]
    Sources --> Gmail["Gmail read-only API"]
    Sources -->|"Metadata only"| DB
    API --> Queue["BullMQ / Redis connection"]
```

The browser talks only to NestJS. Google credentials, PostgreSQL credentials, and Redis credentials stay on the server. The Redis connection is initialized for the later ingestion pipeline; Phase 1 does not enqueue document content or start extraction workers.

## Module boundaries

| NestJS module | Phase 1 responsibility |
| --- | --- |
| `auth` | OAuth authorization code flow, state/nonce protection, PKCE, session cookie, encrypted refresh-token access |
| `users` | Current account, language preference, delete-all-data |
| `family` | Owner-scoped member and alias CRUD |
| `sources` | One Drive and one Gmail selection per account |
| `drive` | Folder/file listing, selected-folder validation, bounded transient downloads |
| `gmail` | Labels, query preview, bounded transient message text and attachment metadata |
| `ingestion` | Paginated metadata inventory, deduplication, saved preview reads |
| `common` | Database access, configuration, validation, authentication helpers, redaction and errors |
| `extraction`, `linking`, `actions`, `notifications`, `search` | Explicit module boundaries reserved for subsequent phases |

`packages/shared` is the contract boundary: domain unions, response models, request types and Zod schemas are shared with the browser. Nest's global `ValidationPipe` validates HTTP DTOs at runtime; TypeScript types alone are not treated as input validation.

## HTTP API

All application endpoints are under `/api`; `/health` is also available without the prefix. Except for login, the OAuth callback, and health, endpoints require a valid session cookie. Mutations also require the session's `X-CSRF-Token` value.

| Method and path | Purpose |
| --- | --- |
| `GET /api/auth/google` | Begin Google sign-in |
| `GET /api/auth/google/callback` | Validate the OAuth response and establish the CareDesk session |
| `POST /api/auth/logout` | Clear the current browser's session cookies |
| `GET /api/users/me` | Current account and language |
| `PATCH /api/users/me` | Update English/Hindi preference |
| `DELETE /api/users/me` | Delete the account and all owned CareDesk rows |
| `GET /api/family` | List family members |
| `POST /api/family` | Create or update a member; `id` selects an existing owned member |
| `DELETE /api/family/:id` | Delete an owned member |
| `GET /api/drive/folders` | Paginated folder picker; optional parent/search |
| `GET /api/drive/files` | Paginated supported-file metadata |
| `GET /api/gmail/labels` | Available Gmail labels |
| `GET /api/gmail/preview` | Paginated query preview without saving a source |
| `GET /api/sources` | Current source selections |
| `POST /api/sources/drive` | Validate and save a Drive folder |
| `POST /api/sources/gmail` | Validate and save a query and optional label |
| `POST /api/sources/:id/sync` | Inventory one provider page of metadata |
| `GET /api/items` | Paginated saved items, optionally filtered by source type |

Provider page tokens are opaque and only continue the same selection. Source sync wraps them in signed cursors bound to the account, selection, and last-sync version. A source change clears its prior preview. The sync operation checks that the source still has the same configuration and sync version before persisting the fetched page, preventing a concurrent edit or refresh from writing stale results.

Sync cursors expire after one hour. Clients return them unchanged and restart at the first page after expiration or a stale-cursor response. The saved timestamp indicates the last persisted preview page, not an exhaustive synchronization.

A first-page refresh rebuilds the loaded preview; subsequent pages append to it. Existing IDs are retained for items that are seen again. This is a Phase 1 inventory strategy, not a processing ledger: it must be revised before a later phase stores extraction results that should survive a preview refresh.

## Storage and tenant boundaries

`users` owns `family_members`, `sources`, `items`, `extractions`, `action_items`, and `notifications`. Composite foreign keys ensure that items reference a source of the same owner and type, and that extractions/actions reference members of the same owner. Chunks and links inherit ownership from items. Link and action-evidence triggers reject references across accounts.

Every table enables row-level security without public client policies. The browser has no Supabase key. The trusted backend role performs owner-scoped SQL; RLS is an additional boundary against accidental direct API access, not a replacement for owner checks in NestJS.

Deleting a user cascades through their records. Deleting a family member preserves documents and clears only the member assignment on extractions/actions. No delete operation in this app deletes a Google Drive file or Gmail message.

| Stored in Phase 1 | Not persisted |
| --- | --- |
| Account ID, email, encrypted refresh token, language | Plaintext refresh/access tokens |
| Family names, relations, aliases, optional birth dates | Original Drive bytes |
| Selected folder ID/name and Gmail query/label | Complete email bodies or attachment bytes |
| Source IDs, external IDs, masked titles, MIME types, dates, external links, status | OCR output, generated embeddings, extracted fields or alerts |

Transient download and message-text helpers are internal service methods for later phases. They operate in memory with size limits, have no public file/body endpoint, and are not used by the normal metadata-preview flow.

## Security decisions

- Google access uses only identity scopes plus `drive.readonly` and `gmail.readonly`.
- Refresh tokens are encrypted with AES-256-GCM, with a fresh nonce for each encryption. Encryption keys come from environment configuration.
- Session JWTs are held in an `httpOnly`, `SameSite=Lax` cookie. Production cookies must use `Secure` over HTTPS.
- OAuth state, nonce and PKCE bind the response to the initiating browser and code verifier. The ID token is verified against the configured client.
- CSRF protection binds mutation requests to the signed-in session. CORS accepts the configured web origin.
- Error handling does not return raw Google request objects, token material, database URLs, or document bodies.
- Recognizable Aadhaar/PAN patterns and context-labelled policy IDs are masked before source titles are stored/displayed. Conservative format matching cannot guarantee recognition of arbitrary opaque filenames. Later extraction must enforce last-four-only references throughout extracted fields and chunks as well.

## Schema notes

The migration preserves the requested entities and adds `extractions.user_id` for tenant ownership and the `(user_id, expiry_date)` index. It also adds supporting uniqueness and owner indexes, bounded confidence/score checks, and a 2,000-character maximum for short chunks and extraction summaries.

`chunks.embedding` is `vector(1024)` with an HNSW cosine index. The vector model is intentionally unselected in Phase 1; whichever embedding model a later phase chooses must produce 1,024 dimensions or migrate the column and index together.

Dates are PostgreSQL `date` values for document dates and birth dates, and `timestamptz` for event timestamps. API date-only values use `YYYY-MM-DD`; the UI renders `DD/MM/YYYY`. Money uses PostgreSQL `numeric(18,2)`, and document currency defaults to INR. Phase 1 does not infer dates or amounts from source text.
